import type { ChatRepository } from "./chat-repository";
import type { ModelRegistryRepository } from "./model-registry-repository";

export interface Repositories {
  chats: ChatRepository;
  models: ModelRegistryRepository;
}
