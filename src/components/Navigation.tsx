import React from 'react';
import { BarChart3, BookOpen, Layers, PlusCircle, Settings } from 'lucide-react';
import type { AppRoute } from '../hooks/useHashRoute';
import { useApp } from '../state/AppContext';
import { computeTodayStats } from '../core';
import { BrandMark } from './Icons';
import { SyncPill } from './SyncPill';

interface NavigationProps {
  route: AppRoute;
  onNavigate: (next: AppRoute) => void;
  onOpenConflicts?: () => void;
}

type NavItem = {
  id: 'decks' | 'library' | 'add' | 'stats' | 'settings';
  label: string;
  route: AppRoute;
  Icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
};

const SIDEBAR_ITEMS: NavItem[] = [
  { id: 'decks', label: 'Колоды', route: { name: 'decks' }, Icon: Layers },
  { id: 'library', label: 'Библиотека', route: { name: 'library' }, Icon: BookOpen },
  { id: 'add', label: 'Добавить', route: { name: 'add' }, Icon: PlusCircle },
  { id: 'stats', label: 'Статистика', route: { name: 'stats' }, Icon: BarChart3 },
  { id: 'settings', label: 'Настройки', route: { name: 'settings' }, Icon: Settings },
];

const NAV_ITEMS: NavItem[] = [
  { id: 'decks', label: 'Колоды', route: { name: 'decks' }, Icon: Layers },
  { id: 'add', label: 'Добавить', route: { name: 'add' }, Icon: PlusCircle },
  { id: 'stats', label: 'Статистика', route: { name: 'stats' }, Icon: BarChart3 },
  { id: 'settings', label: 'Настройки', route: { name: 'settings' }, Icon: Settings },
];

export const SidebarNav: React.FC<NavigationProps> = ({ route, onNavigate, onOpenConflicts }) => {
  const { revlog, getCurrentStudyDay } = useApp();
  const todayStats = computeTodayStats(revlog, getCurrentStudyDay());

  return (
    <aside className="sidebar-nav" aria-label="Основная навигация">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '4px 10px 24px',
        }}
      >
        <BrandMark size={28} />
        <span
          style={{
            fontSize: 18,
            fontWeight: 700,
            letterSpacing: '-0.02em',
            color: 'var(--text-primary)',
            whiteSpace: 'nowrap',
          }}
        >
          Карта
        </span>
      </div>

      <nav style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
        {SIDEBAR_ITEMS.map(({ id, label, route: target, Icon }) => {
          const active = route.name === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onNavigate(target)}
              aria-current={active ? 'page' : undefined}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                width: '100%',
                minHeight: 44,
                padding: '0 12px',
                borderRadius: 12,
                border: 'none',
                cursor: 'pointer',
                fontSize: 14,
                fontWeight: active ? 600 : 500,
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)',
                textAlign: 'left',
                whiteSpace: 'nowrap',
                transition: 'background-color 140ms ease, color 140ms ease',
              }}
            >
              <Icon size={19} strokeWidth={active ? 2.2 : 1.85} />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>

      <div
        style={{
          borderTop: '1px solid var(--border-subtle)',
          paddingTop: 14,
          paddingLeft: 6,
          paddingRight: 6,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            fontSize: 12,
            color: 'var(--text-muted)',
            paddingLeft: 8,
            paddingRight: 8,
          }}
        >
          <span>Сегодня</span>
          <span className="tnum" style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {todayStats.reviewedCount} повт.
          </span>
        </div>
        <SyncPill
          onOpenSettings={() => onNavigate({ name: 'settings' })}
          onOpenConflicts={onOpenConflicts}
        />
      </div>
    </aside>
  );
};

export const BottomTabBar: React.FC<NavigationProps> = ({ route, onNavigate }) => {
  return (
    <nav className="bottom-tab-bar" aria-label="Навигация">
      {NAV_ITEMS.map(({ id, label, route: target, Icon }) => {
        const active = route.name === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onNavigate(target)}
            aria-current={active ? 'page' : undefined}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 3,
              minHeight: 58,
              padding: '6px 4px',
              background: 'transparent',
              border: 'none',
              cursor: 'pointer',
              color: active ? 'var(--accent)' : 'var(--text-muted)',
              fontSize: 11,
              fontWeight: active ? 600 : 500,
              whiteSpace: 'nowrap',
            }}
          >
            <Icon size={21} strokeWidth={active ? 2.25 : 1.8} />
            <span>{label}</span>
          </button>
        );
      })}
    </nav>
  );
};
