/**
 * Compile-time exhaustiveness check for a switch over a discriminated union: call it in the
 * default branch, and adding a union member without handling it becomes a type error.
 * It does nothing at runtime, so values from IPC or old files still fall through safely.
 */
export function exhaustive(value: never): void {
  void value;
}
