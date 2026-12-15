// Named shapes of responses, taken from the generated schema (it has no named components).
import type { paths } from './schema.d.ts';

type Ok<Op> = Op extends { responses: { 200: { content: { 'application/json': infer B } } } }
  ? B
  : never;

export type HostList = Ok<paths['/api/v1/hosts']['get']>;
export type HostListItem = HostList['items'][number];
export type Host = HostListItem;
export type GroupList = Ok<paths['/api/v1/groups']['get']>;
export type Group = GroupList['items'][number];
export type Alerts = Ok<paths['/api/v1/alerts']['get']>;
export type HostDetail = Ok<paths['/api/v1/hosts/{id}']['get']>;
export type Category = HostDetail['categories'][number];
export type GraphInfo = Category['graphs'][number];
export type GraphData = Ok<paths['/api/v1/hosts/{id}/data']['get']>['graphs'][number];
export type EventList = Ok<paths['/api/v1/events']['get']>;
export type EventItem = EventList['items'][number];
export type GraphDetail = Ok<paths['/api/v1/hosts/{id}/graphs/{key}']['get']>;
export type FieldInfo = GraphDetail['fields'][number];

export type UserList = Ok<paths['/api/v1/users']['get']>;
export type User = UserList['items'][number];
export type InviteList = Ok<paths['/api/v1/invites']['get']>;
export type Invite = InviteList['items'][number];
export type HostAccessList = Ok<paths['/api/v1/hosts/{id}/access']['get']>;
export type HostAccess = HostAccessList['items'][number];
export type GroupAccessList = Ok<paths['/api/v1/groups/{id}/access']['get']>;
export type MuteList = Ok<paths['/api/v1/me/mutes']['get']>;
export type Mute = MuteList['items'][number];
export type BackupList = Ok<paths['/api/v1/admin/backups']['get']>;
export type Backup = BackupList['items'][number];
export type SystemEventList = Ok<paths['/api/v1/admin/events']['get']>;
export type SystemEvent = SystemEventList['items'][number];
