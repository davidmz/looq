import { Type } from 'typebox';

export type GroupRow = {
  id: number;
  public_id: string;
  name: string;
  position: number;
  version: number;
};

export const Group = Type.Object({
  id: Type.String(),
  name: Type.String(),
  position: Type.Integer(),
  /** Hosts of the group the user sees. */
  hostCount: Type.Integer(),
  version: Type.Integer(),
});

export const toGroup = (g: GroupRow, hostCount: number) => ({
  id: g.public_id,
  name: g.name,
  position: g.position,
  hostCount,
  version: g.version,
});
