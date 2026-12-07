import { defineRoles } from "@clinia/ai";

export const studioRoles = defineRoles({
  chat: { kind: "language" },
});

export type StudioRole = keyof typeof studioRoles;

export const STUDIO_ROLES = Object.keys(studioRoles) as StudioRole[];
