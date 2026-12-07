export interface SnapGuide {
  orientation: 'horizontal' | 'vertical';
  position: number;
}

export function snapValue(
  value: number,
  gridSize: number,
  enabled: boolean,
): number {
  if (!enabled || gridSize <= 0) return value;
  return Math.round(value / gridSize) * gridSize;
}
