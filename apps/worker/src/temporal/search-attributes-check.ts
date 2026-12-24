import { SEARCH_ATTRIBUTE_REGISTRATIONS } from '@repo/contracts/workflow-attributes';
import { type Client, isGrpcServiceError } from '@temporalio/client';

/** gRPC INVALID_ARGUMENT: the server understood the query and refused it. */
const INVALID_ARGUMENT = 3;

/**
 * Throws, naming every attribute to register, unless the namespace has all
 * the job search attributes (add-workflow-search-attributes D5). Otherwise
 * each run would stall at its first upsert.
 *
 * It asks with a query per attribute, which needs only the permission the
 * worker already has on Temporal Cloud. The server also refuses a value of
 * the wrong type, except that it takes Int for Double and the reverse.
 */
export async function assertSearchAttributesRegistered(
  client: Client,
): Promise<void> {
  const checked = await Promise.all(
    SEARCH_ATTRIBUTE_REGISTRATIONS.map(async ({ name, type, probeQuery }) => {
      try {
        await client.workflow.count(probeQuery);
        return null;
      } catch (err) {
        if (isInvalidArgument(err)) return `${name} (${type})`;
        // Unreachable, not allowed, ...: says nothing about registration.
        throw err;
      }
    }),
  );
  const missing = checked.filter((name) => name !== null);
  if (missing.length > 0) {
    throw new Error(
      `Temporal namespace "${client.options.namespace}" is missing search attributes, or has them with another type: ${missing.join(', ')}. Register them first: see "Search attributes" in docs/running-locally.md`,
    );
  }
}

/** The client may wrap the gRPC error, so its cause is checked too. */
function isInvalidArgument(err: unknown): boolean {
  if (isGrpcServiceError(err)) return err.code === INVALID_ARGUMENT;
  return err instanceof Error && err.cause !== undefined
    ? isInvalidArgument(err.cause)
    : false;
}
