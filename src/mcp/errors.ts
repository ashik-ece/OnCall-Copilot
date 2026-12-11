export type ToolErrorCode = 'invalid_input' | 'not_found' | 'timeout' | 'internal';

/** An error the model can act on: a code and a short message, never a stack trace. */
export class ToolError extends Error {
  override name = 'ToolError';
  code: ToolErrorCode;

  constructor(code: ToolErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
