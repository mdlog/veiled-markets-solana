// Placeholders for the venue features (NEAR-PORT §4.3) that this Solana deployment does not serve yet.
//
// Every function or value here keeps the name and the shape the NEAR pages import, so the pages compile unchanged
// behind their FEATURES flag. Each one throws VenueUnavailableError: never fake data, never NEAR data. When workstream
// W7 wires the venue, its module in lib/solana/venue/ replaces the entry.
import { VenueUnavailableError } from './errors';

/** A typed stand-in: same signatures as the original, and every call throws. */
export function unavailable<F extends (...args: never[]) => unknown>(what: string): F {
  const fn = (() => {
    throw new VenueUnavailableError(what);
  }) as unknown as F;
  return fn;
}

/** A typed stand-in value (a pool record, a config): reading any property throws. */
export function unavailableValue<T>(what: string): T {
  return new Proxy(
    {},
    {
      get() {
        throw new VenueUnavailableError(what);
      },
    },
  ) as T;
}

/** The error every placeholder throws, for the UI to catch and show. */
export const venueUnavailable = (what: string) => new VenueUnavailableError(what);

/** A build*Inputs helper of a venue panel: it returns the inputs it was given, and running them throws. */
export function unavailableInputs(what: string) {
  return (...args: unknown[]): { functionName: string; inputs: string[] } => {
    void what;
    return {
      functionName: String(args[0] ?? 'venue_action'),
      inputs: args.slice(1).map((a) => String(a)),
    };
  };
}
