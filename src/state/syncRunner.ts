import {
  SCHEMA_VERSION,
  buildSyncFilesMap,
  diffFileMaps,
  threeWayMergeSnapshots,
  type RepositoryDataSnapshot,
  type SyncBaseRecord,
  type SyncConfig,
  type SyncConflict,
} from '../core';
import {
  GitHubSyncError,
  getRemoteHeadCommit,
  pullRemoteSnapshot,
  pushAtomicCommit,
  verifyGitHubConnection,
  type VerifyResult,
} from '../services/githubSync';

export type SyncExecutionOutcome =
  | {
      kind: 'first_connect_remote_exists';
      remoteMeta: NonNullable<VerifyResult['remoteMeta']>;
      branchCommitSha: string;
      collectionIdMismatch: boolean;
      isLocalUntouchedDemo: boolean;
    }
  | {
      kind: 'synced';
      snapshot: RepositoryDataSnapshot;
      base: SyncBaseRecord;
      conflicts: SyncConflict[];
      pushed: boolean;
      srsDualReviewedCount: number;
      revlogAddedCount: number;
    }
  | {
      kind: 'up_to_date';
    };

export interface ExecuteSyncParams {
  config: SyncConfig;
  localSnapshot: RepositoryDataSnapshot;
  base: SyncBaseRecord | null;
  forceFirstConnectMode?: 'replace' | 'merge';
  onRateLimit?: (retryAtMs: number) => void;
}

const MAX_422_RETRIES = 3;

export async function executeGitHubSync(params: ExecuteSyncParams): Promise<SyncExecutionOutcome> {
  const { config, base, forceFirstConnectMode, onRateLimit } = params;
  const localSnapshot: RepositoryDataSnapshot = params.localSnapshot;

  // 1) Первое подключение (ещё нет lastSyncedCommitSha)
  if (!config.lastSyncedCommitSha && !forceFirstConnectMode) {
    const verify = await verifyGitHubConnection(config, onRateLimit);

    if (verify.hasRemoteData && verify.remoteMeta) {
      if ((verify.remoteMeta.schemaVersion ?? 1) > SCHEMA_VERSION) {
        throw new GitHubSyncError(
          'schema_mismatch',
          `Удалённая схема (v${verify.remoteMeta.schemaVersion}) новее поддерживаемой (v${SCHEMA_VERSION}). Обновите приложение перед синхронизацией.`,
        );
      }
      const remoteColId = verify.remoteMeta.collectionId;
      const localColId = localSnapshot.meta.collectionId;
      const isLocalUntouchedDemo = Boolean(localSnapshot.meta.isDemoSeed);
      const collectionIdMismatch = Boolean(
        remoteColId && localColId && remoteColId !== localColId && !isLocalUntouchedDemo,
      );

      return {
        kind: 'first_connect_remote_exists',
        remoteMeta: verify.remoteMeta,
        branchCommitSha: verify.branchCommitSha ?? '',
        collectionIdMismatch,
        isLocalUntouchedDemo,
      };
    }

    // Репозиторий пустой (нет data/meta.json) — пушим локальную коллекцию первым коммитом
    const head = await getRemoteHeadCommit(config, onRateLimit);
    const cleanLocal: RepositoryDataSnapshot = {
      ...localSnapshot,
      meta: { ...localSnapshot.meta, isDemoSeed: false, updatedAt: Date.now() },
    };
    const { files: nextFiles, metaWithShards } = buildSyncFilesMap(cleanLocal);
    const finalLocal: RepositoryDataSnapshot = { ...cleanLocal, meta: metaWithShards };
    const changed = Object.entries(nextFiles).map(([path, content]) => ({ path, content }));

    const commit = await pushAtomicCommit(
      config,
      head.commitSha,
      head.treeSha,
      changed,
      [],
      `sync: initial upload (${finalLocal.notes.length} notes, ${finalLocal.cards.length} cards)`,
      onRateLimit,
    );

    return {
      kind: 'synced',
      snapshot: finalLocal,
      base: {
        commitSha: commit.commitSha,
        files: nextFiles,
        snapshot: finalLocal,
        savedAt: Date.now(),
      },
      conflicts: [],
      pushed: true,
      srsDualReviewedCount: 0,
      revlogAddedCount: 0,
    };
  }

  // 2) Обычный цикл или явный выбор при первом подключении (с ретраем при 422)
  for (let attempt = 0; attempt < MAX_422_RETRIES; attempt++) {
    const head = await getRemoteHeadCommit(config, onRateLimit);

    // Если пользователь выбрал «Скачать с GitHub и заменить локальные данные»
    if (forceFirstConnectMode === 'replace' && attempt === 0) {
      const remote = await pullRemoteSnapshot(
        config,
        head.commitSha,
        head.treeSha,
        null,
        null,
        onRateLimit,
      );
      return {
        kind: 'synced',
        snapshot: {
          ...remote.snapshot,
          meta: { ...remote.snapshot.meta, isDemoSeed: false },
        },
        base: {
          commitSha: remote.commitSha,
          files: remote.files,
          snapshot: remote.snapshot,
          savedAt: Date.now(),
        },
        conflicts: [],
        pushed: false,
        srsDualReviewedCount: 0,
        revlogAddedCount: remote.snapshot.revlog.length,
      };
    }

    const remoteChanged = !config.lastSyncedCommitSha || head.commitSha !== config.lastSyncedCommitSha;

    // Если удалённая ветка не менялась — просто проверяем локальный diff и пушим при наличии
    if (!remoteChanged && base && !forceFirstConnectMode) {
      const { files: nextFiles, metaWithShards } = buildSyncFilesMap(localSnapshot);
      const diff = diffFileMaps(base.files, nextFiles);
      if (diff.changed.length === 0 && diff.deleted.length === 0) {
        return { kind: 'up_to_date' };
      }

      try {
        const finalLocal: RepositoryDataSnapshot = { ...localSnapshot, meta: metaWithShards };
        const commit = await pushAtomicCommit(
          config,
          head.commitSha,
          head.treeSha,
          diff.changed,
          diff.deleted,
          `sync: update (${diff.changed.length} changed, ${diff.deleted.length} removed)`,
          onRateLimit,
        );
        return {
          kind: 'synced',
          snapshot: finalLocal,
          base: {
            commitSha: commit.commitSha,
            files: nextFiles,
            snapshot: finalLocal,
            savedAt: Date.now(),
          },
          conflicts: [],
          pushed: true,
          srsDualReviewedCount: 0,
          revlogAddedCount: 0,
        };
      } catch (err) {
        if (err instanceof GitHubSyncError && err.code === 'conflict_422' && attempt + 1 < MAX_422_RETRIES) {
          continue;
        }
        throw err;
      }
    }

    // Удалённая ветка изменилась (или первый merge) — инкрементальный pull + 3-way merge
    const remote = await pullRemoteSnapshot(
      config,
      head.commitSha,
      head.treeSha,
      forceFirstConnectMode === 'merge' ? null : config.lastSyncedCommitSha,
      forceFirstConnectMode === 'merge' ? null : (base?.files ?? null),
      onRateLimit,
    );

    const mergeResult = threeWayMergeSnapshots(
      forceFirstConnectMode === 'merge' ? null : (base?.snapshot ?? null),
      localSnapshot,
      remote.snapshot,
    );

    const { files: mergedFiles, metaWithShards } = buildSyncFilesMap(mergeResult.merged);
    const mergedSnapshot: RepositoryDataSnapshot = {
      ...mergeResult.merged,
      meta: metaWithShards,
    };

    const pushDiff = diffFileMaps(remote.files, mergedFiles);
    let finalCommitSha = remote.commitSha;
    let pushed = false;

    if (pushDiff.changed.length > 0 || pushDiff.deleted.length > 0) {
      try {
        const commit = await pushAtomicCommit(
          config,
          remote.commitSha,
          remote.treeSha,
          pushDiff.changed,
          pushDiff.deleted,
          `sync: merge (${pushDiff.changed.length} changed, ${pushDiff.deleted.length} removed)`,
          onRateLimit,
        );
        finalCommitSha = commit.commitSha;
        pushed = true;
      } catch (err) {
        if (err instanceof GitHubSyncError && err.code === 'conflict_422' && attempt + 1 < MAX_422_RETRIES) {
          continue;
        }
        throw err;
      }
    }

    return {
      kind: 'synced',
      snapshot: mergedSnapshot,
      base: {
        commitSha: finalCommitSha,
        files: mergedFiles,
        snapshot: mergedSnapshot,
        savedAt: Date.now(),
      },
      conflicts: mergeResult.conflicts,
      pushed,
      srsDualReviewedCount: mergeResult.summary.srsDualReviewedCount,
      revlogAddedCount: mergeResult.summary.revlogAddedCount,
    };
  }

  throw new GitHubSyncError(
    'conflict_422',
    'Не удалось завершить синхронизацию из-за одновременного обновления с другого устройства. Попробуйте снова.',
  );
}
