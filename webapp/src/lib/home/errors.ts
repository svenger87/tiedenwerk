/**
 * Why a home request could not be answered — RFC-011 §4.4, "fail closed".
 *
 * In their own module, with no imports, so the pure decision flow in
 * `devices.ts` can recognise them without pulling in the database or the
 * network, and the specs can throw them from stubs.
 *
 * Messages never contain a URL, a token or a response body from Home
 * Assistant — only a status code at most — because they reach logs.
 */

/** Home Assistant is not connected for this family, or its address is unusable. */
export class HomeUnavailable extends Error {
  constructor(message = "Home Assistant is not connected") {
    super(message);
    this.name = "HomeUnavailable";
  }
}

/** Home Assistant was asked and did not answer usefully: unreachable, an error, or nonsense. */
export class HomeUpstreamError extends Error {
  constructor(message = "Home Assistant did not answer") {
    super(message);
    this.name = "HomeUpstreamError";
  }
}

/** The family's catalogue could not be read, so nothing can be shown to be in it. */
export class CatalogueUnavailable extends Error {
  constructor(message = "The device catalogue could not be read") {
    super(message);
    this.name = "CatalogueUnavailable";
  }
}

/**
 * The command would reach a car whose control from the screens and the
 * assistant is off (lib/vehicles/control-guard.ts). Nothing was sent.
 */
export class VehicleControlOff extends Error {
  constructor(public readonly nickname: string | null = null) {
    super("Control of this car from the screens and the assistant is off");
    this.name = "VehicleControlOff";
  }
}

/** Whether the command would reach a car with control off could not be told: the cars could not be read. */
export class VehicleControlUnknown extends Error {
  constructor(message = "The family's cars could not be read") {
    super(message);
    this.name = "VehicleControlUnknown";
  }
}

/**
 * A service call Tiedenwerk never sends: a control character in its data, or
 * a domain it refuses whole (lib/vehicles/control-guard.ts). Nothing was sent.
 */
export class UnsafeServiceCall extends Error {
  constructor(message = "This service call is not sent to Home Assistant") {
    super(message);
    this.name = "UnsafeServiceCall";
  }
}
