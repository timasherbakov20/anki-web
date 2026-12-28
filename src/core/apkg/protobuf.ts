/**
 * Лёгкий встроенный декодер wire-формата Protocol Buffers без внешних зависимостей.
 * Поддерживает varint (uint64/int64), length-delimited (bytes/UTF-8 string), fixed32 и fixed64.
 * Используется для разбора таблицы `media` и blob-конфигураций в `collection.anki21b`.
 */

export interface ProtobufField {
  fieldNumber: number;
  wireType: number;
  varint?: bigint;
  bytes?: Uint8Array;
}

export interface AnkiMediaProtoEntry {
  zipKey: string;
  name: string;
  size: number;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function readVarint(
  data: Uint8Array,
  offset: number,
): { value: bigint; nextOffset: number } {
  let result = 0n;
  let shift = 0n;
  let pos = offset;

  while (pos < data.length) {
    const byte = data[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
    if (shift > 70n) {
      throw new Error('Protobuf varint overflow');
    }
  }
  throw new Error('Unexpected end of protobuf varint');
}

export function decodeProtobufFields(data: Uint8Array): ProtobufField[] {
  const fields: ProtobufField[] = [];
  let offset = 0;

  while (offset < data.length) {
    const tagRes = readVarint(data, offset);
    offset = tagRes.nextOffset;
    const tag = Number(tagRes.value);
    const fieldNumber = tag >>> 3;
    const wireType = tag & 0x07;

    if (fieldNumber === 0) break;

    if (wireType === 0) {
      const val = readVarint(data, offset);
      offset = val.nextOffset;
      fields.push({ fieldNumber, wireType, varint: val.value });
    } else if (wireType === 1) {
      if (offset + 8 > data.length) throw new Error('Unexpected EOF in fixed64');
      fields.push({ fieldNumber, wireType, bytes: data.subarray(offset, offset + 8) });
      offset += 8;
    } else if (wireType === 2) {
      const lenRes = readVarint(data, offset);
      offset = lenRes.nextOffset;
      const len = Number(lenRes.value);
      if (!Number.isSafeInteger(len) || len < 0 || offset + len > data.length) {
        throw new Error('Invalid length-delimited protobuf field');
      }
      fields.push({ fieldNumber, wireType, bytes: data.subarray(offset, offset + len) });
      offset += len;
    } else if (wireType === 5) {
      if (offset + 4 > data.length) throw new Error('Unexpected EOF in fixed32');
      fields.push({ fieldNumber, wireType, bytes: data.subarray(offset, offset + 4) });
      offset += 4;
    } else {
      throw new Error(`Unsupported protobuf wire type: ${wireType}`);
    }
  }

  return fields;
}

export function decodeUtf8(bytes: Uint8Array | undefined): string {
  return bytes ? utf8Decoder.decode(bytes) : '';
}

/**
 * Разбирает бинарный файл `media` современного формата Anki (.anki21b):
 * message MediaEntries { repeated MediaEntry entries = 1; }
 * message MediaEntry { string name = 1; uint32 size = 2; bytes sha1 = 3; }
 */
export function parseAnkiMediaProtobuf(data: Uint8Array): AnkiMediaProtoEntry[] {
  const outerFields = decodeProtobufFields(data);
  const result: AnkiMediaProtoEntry[] = [];
  let index = 0;

  for (const field of outerFields) {
    if (field.fieldNumber === 1 && field.wireType === 2 && field.bytes) {
      const inner = decodeProtobufFields(field.bytes);
      let name = '';
      let size = 0;
      for (const inf of inner) {
        if (inf.fieldNumber === 1 && inf.wireType === 2 && inf.bytes) {
          name = decodeUtf8(inf.bytes);
        } else if (inf.fieldNumber === 2 && inf.wireType === 0 && inf.varint !== undefined) {
          size = Number(inf.varint);
        }
      }
      if (name) {
        result.push({ zipKey: String(index), name, size });
      }
      index++;
    }
  }

  return result;
}

/**
 * Декодирует protobuf поля `templates.config` из `collection.anki21b`:
 * message Template.Config { string q_format = 1; string a_format = 2; ... }
 */
export function parseAnkiTemplateConfigProtobuf(
  data: Uint8Array,
): { front: string; back: string } {
  const fields = decodeProtobufFields(data);
  let front = '';
  let back = '';

  for (const f of fields) {
    if (f.fieldNumber === 1 && f.wireType === 2 && f.bytes) {
      front = decodeUtf8(f.bytes);
    } else if (f.fieldNumber === 2 && f.wireType === 2 && f.bytes) {
      back = decodeUtf8(f.bytes);
    }
  }

  return { front, back };
}

/**
 * Декодирует protobuf поля `notetypes.config` из `collection.anki21b`:
 * message Notetype.Config { enum Kind { NORMAL = 0; CLOZE = 1; } Kind kind = 1; ... }
 */
export function parseAnkiNotetypeKindProtobuf(data: Uint8Array): 'normal' | 'cloze' {
  try {
    const fields = decodeProtobufFields(data);
    for (const f of fields) {
      if (f.fieldNumber === 1 && f.wireType === 0 && f.varint !== undefined) {
        return Number(f.varint) === 1 ? 'cloze' : 'normal';
      }
    }
  } catch {
    // ignore malformed config and fall back to normal
  }
  return 'normal';
}

/**
 * Кодирует простой message с length-delimited строками/varint — полезно в юнит-тестах.
 */
export function hasZstdMagic(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x28 &&
    bytes[1] === 0xb5 &&
    bytes[2] === 0x2f &&
    bytes[3] === 0xfd
  );
}
