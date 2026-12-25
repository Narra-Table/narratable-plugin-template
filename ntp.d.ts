// NarraTable v2 Plugin Runtime Type Declarations
export interface RoomStateValue {
  key: string;
  revision: string;
  data: unknown;
}

export interface SpaceStateRecord {
  key: string;
  revision: string;
  data: unknown;
}

export interface PluginCpi {
  canWriteShared(): boolean;
  readCharacter(roomCharacterId: string): {
    roomCharacterId: string;
    revision: string;
    data: unknown;
  };
  writeCharacter(roomCharacterId: string, expectedRevision: string, data: unknown): boolean;
  readBotCard?(): {
    characterId: string;
    revision: string;
    data: unknown;
  } | null;
  readRoomState(key: string): RoomStateValue | null;
  writeRoomState(key: string, expectedRevision: string, data: unknown): boolean;
  readSpaceState?(key: string): SpaceStateRecord | null;
  writeSpaceState?(key: string, data: unknown, expectedRevision?: string): SpaceStateRecord;
  roll(sides: number): number;
  reply(text: string, avatarLabel?: string): boolean;
}

export type NarrowAudience = "self_and_kp" | "kp";

export interface ParseContext {
  roomCharacterId?: string;
  mentionedRoomCharacterIds?: string[];
}

export interface ParseResult {
  targetAction: string;
  structuredInput: unknown;
  narrowAudience?: NarrowAudience;
}
