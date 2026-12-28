// `wiz whoami` is the example READ command. Copy this shape for new read
// commands: get the client, call it, report the result.

import { createClient } from "../client-helpers.js";
import { reporter } from "../output.js";

export async function whoamiCommand(
  opts: { json?: boolean; account?: string; baseUrl?: string; verbose?: boolean; readOnly?: boolean } = {}
): Promise<void> {
  const me = await createClient(opts).whoami();

  reporter(opts).result(me);
}
