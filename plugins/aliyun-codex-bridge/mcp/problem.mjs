export class Problem extends Error {
  constructor(code, message, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
export function check(ok, code = 'INVALID_ARGUMENT', message = '参数不符合工具说明。', details) {
  if (!ok) throw new Problem(code, message, details);
}
