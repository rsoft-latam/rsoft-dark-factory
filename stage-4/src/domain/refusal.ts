/** The refusals the specification names, with the status each one is answered with. */
const STATUS = {
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  method_not_allowed: 405,
  stale_time: 409,
  token_taken: 409,
  already_released: 409,
  already_exists: 409,
  already_exploited: 409,
  already_planned: 409,
  already_yanked: 409,
  withdrawn: 409,
  before_publication: 409,
  not_exposed: 409,
  unknown_release: 409,
  idempotency_key_reuse: 409,
  validation_failed: 422,
} as const;

export type RefusalCode = keyof typeof STATUS;

/** Thrown when a request is refused. Nothing has changed when it is thrown. */
export class Refusal extends Error {
  readonly code: RefusalCode;

  constructor(code: RefusalCode, message: string) {
    super(message);
    this.code = code;
  }

  get status(): number {
    return STATUS[this.code];
  }
}
