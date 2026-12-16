import { readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';

// StandardSchemaValidationPipe validates only the parameters that declare a
// schema: a `@Body()` or `@Query()` without one is passed through unchecked,
// with no error anywhere (use-native-schema-validation D4). This test reads
// Nest's route-argument metadata of every controller under src/ and fails on
// any such parameter. `@Param()` is left out on purpose: ids are matched by
// the services, so a malformed id answers 404 like an unknown one.

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const CHECKED: ReadonlyMap<RouteParamtypes, string> = new Map([
  [RouteParamtypes.BODY, '@Body()'],
  [RouteParamtypes.QUERY, '@Query()'],
]);

interface RouteArg {
  index: number;
  schema?: unknown;
}

function controllerFiles(): string[] {
  return readdirSync(SRC_DIR, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.controller.ts'))
    .map((file) => join(SRC_DIR, file));
}

async function checkedArgs(): Promise<{ where: string; schema: unknown }[]> {
  const found: { where: string; schema: unknown }[] = [];
  // Loaded in parallel: each controller pulls in its services' imports.
  const modules = await Promise.all(
    controllerFiles().map(
      (file) =>
        import(pathToFileURL(file).href) as Promise<Record<string, unknown>>,
    ),
  );
  for (const exports of modules) {
    for (const value of Object.values(exports)) {
      if (typeof value !== 'function') continue;
      const controller = value as { name: string; prototype: object };
      for (const method of Object.getOwnPropertyNames(controller.prototype)) {
        const args = (Reflect.getMetadata(
          ROUTE_ARGS_METADATA,
          controller,
          method,
        ) ?? {}) as Record<string, RouteArg>;
        for (const [key, arg] of Object.entries(args)) {
          const decorator = CHECKED.get(Number(key.split(':')[0]));
          if (!decorator) continue;
          found.push({
            where: `${controller.name}.${method} ${decorator} (argument ${arg.index})`,
            schema: arg.schema,
          });
        }
      }
    }
  }
  return found;
}

describe('request schemas', () => {
  it('every @Body() and @Query() of every controller declares a schema', async () => {
    const args = await checkedArgs();

    // Guards against the scan finding nothing (a moved folder, a renamed
    // metadata key): today there are 5 such parameters.
    expect(args.length).toBeGreaterThanOrEqual(5);
    expect(
      args.filter((arg) => arg.schema === undefined).map((arg) => arg.where),
    ).toEqual([]);
    // Importing every controller takes seconds when all suites run at once.
  }, 30_000);
});
