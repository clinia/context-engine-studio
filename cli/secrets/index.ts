import { Command, Option } from "commander";
import z from "zod";
import { EncryptedStudioModelRegistry } from "@/core/ai/studio-model-registry";
import { secretKeyRingSource } from "@/core/config/config";
import { createConsoleLogger } from "@/core/logging/console-logger";
import { generateSecretKey, loadSecretKeyRing, SecretBox } from "@/core/secrets";
import { openDatabase } from "@/persistence/postgres/database/connection";
import { parseDatabaseUrl } from "@/persistence/postgres/database/database-url";
import { PgModelRegistryRepository } from "@/persistence/postgres/pg-model-registry-repository";
import { databaseUrlOption, databaseUrlOptionSchema } from "../deps/flags";

const generateKeyCommand = new Command("generate-key")
  .description("Print a new secret key, for STUDIO_SECRET_KEY")
  .action(() => {
    process.stdout.write(`${generateSecretKey()}\n`);
  });

const rotateCommandOptionsSchema = z.object({
  ...databaseUrlOptionSchema.shape,
  secretKey: z.string().optional(),
  previousSecretKeys: z.string().optional(),
});

const rotateCommand = new Command("rotate")
  .description(
    "Seal every stored secret with the current key; the studio also does this when it starts",
  )
  .addOption(databaseUrlOption)
  .addOption(
    new Option("--secret-key <key>", "current key, base64 of 32 bytes").env("STUDIO_SECRET_KEY"),
  )
  .addOption(
    new Option("--previous-secret-keys <keys>", "comma-separated keys being retired").env(
      "STUDIO_SECRET_KEY_PREVIOUS",
    ),
  )
  .action(async (rawOptions) => {
    const options = rotateCommandOptionsSchema.parse(rawOptions);
    const database = parseDatabaseUrl(options.databaseUrl);
    const keys = loadSecretKeyRing(
      secretKeyRingSource(
        {
          STUDIO_SECRET_KEY: options.secretKey,
          STUDIO_SECRET_KEY_PREVIOUS: options.previousSecretKeys,
        },
        database,
      ),
    );
    await using connection = openDatabase(database);
    const registry = new EncryptedStudioModelRegistry(
      new PgModelRegistryRepository(connection.db),
      new SecretBox(keys.current, keys.previous),
      createConsoleLogger(),
    );
    const resealed = await registry.resealStale();
    process.stdout.write(`${resealed} secret(s) sealed again with the current key\n`);
  });

const secretsCommand = new Command("secrets").description(
  "Manage the key that seals stored secrets",
);

secretsCommand.addCommand(generateKeyCommand);
secretsCommand.addCommand(rotateCommand);

export { secretsCommand };
