# Synchronized deck room API

All responses use `Cache-Control: no-store`. Room credentials are opaque bearer tokens. Store them per room and never put them in URLs.

## Create

`POST /api/mirror/rooms`

```json
{ "name": "Host", "playlist": "classics" }
```

`playlist` is `classics` or `community`; it defaults to `classics`. An optional legal eight-card `deck` starts the room with a custom selection. A same-deck room never requires the Mirror card.

Response: `{ "credential": { "roomId", "seat": "a", "token" }, "room": MirrorRoomView }`.

## Join

`GET /api/mirror/invite/:code`

What someone holding a link may see before joining: `{ hostName, full }`. 404 when the room is gone. Counts toward the join limit.

`POST /api/mirror/join`

```json
{ "code": "ABC123", "name": "Friend" }
```

Response: `{ "credential": { "roomId", "seat": "b", "token" }, "room": MirrorRoomView }`.

## Poll

`GET /api/mirror/rooms/:id` with `Authorization: Bearer <token>`.

Response: `{ "room": MirrorRoomView }`. Both seats receive the same `deck`; `viewer` is seat-specific. Poll after a command or on a short interval to synchronize clients.

## Host commands

`POST /api/mirror/rooms/:id/command` with `Authorization: Bearer <token>`.

Every command includes the current `expectedRevision` and a unique `commandId`. Retrying the exact command is idempotent. Reusing a command ID with another payload or mutating a stale revision returns `409`.

```json
{ "action": "next", "expectedRevision": 4, "commandId": "uuid" }
```

Actions:

- `next`, `previous`, or `shuffle`
- `edit` plus a legal eight-card `deck`
- `playlist` plus `playlist: "classics" | "community"`

Only seat `a` can mutate the room. Response: `{ "room": MirrorRoomView }`.

`next` and `shuffle` do not repeat a playlist candidate until that playlist is exhausted. `previous` and forward `next` traverse durable room history, including edits and source provenance. Existing room snapshots remain readable even if they reference an older, retired playlist.

`previous` reaches the last 300 decks and a retry matches the last 50 commands of a room. The `community` playlist holds published catalog decks only; decks players share with friends never appear in it.

## Limits

Per connection (IPv6 counted by /64): 20 new rooms and 30 joins per 10 minutes, 600 requests per minute. A `429` carries `Retry-After`. A room nobody joined is removed 3 days after its last change, others after 30 days.
