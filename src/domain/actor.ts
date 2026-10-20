export type UserActor = { type: "user"; id: "me" };
export type AgentActor = { type: "agent"; id: string };
export type Actor = UserActor | AgentActor;

// 個人利用のため人間は1人。ID は固定
export const USER_ID = "me";
export const USER: UserActor = { type: "user", id: USER_ID };
