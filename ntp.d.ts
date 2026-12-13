// NarraTable v2 Plugin Runtime Type Declarations
export interface PluginCpi {
  canWriteShared(): boolean;
  readCharacter(roomCharacterId: string): {
    roomCharacterId: string;
    revision: string;
    data: unknown;
  };
  writeCharacter(roomCharacterId: string, expectedRevision: string, data: unknown): boolean;
  roll(sides: number): number;
  reply(text: string): boolean;
}
