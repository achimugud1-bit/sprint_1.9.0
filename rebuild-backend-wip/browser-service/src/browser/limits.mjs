// Pixel-bounds check for click_at, matching the legacy clampPoint rule.
export function clampPoint(x, y, viewport = { width: 1280, height: 800 }) {
  const width = viewport?.width || 1280;
  const height = viewport?.height || 800;
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    const err = new Error('Give x and y as whole pixels from the latest screenshot.');
    err.name = 'InvalidPoint';
    throw err;
  }
  if (x < 0 || y < 0 || x >= width || y >= height) {
    const err = new Error(`Those coordinates are outside the page. Use x from 0 to ${width - 1} and y from 0 to ${height - 1}.`);
    err.name = 'InvalidPoint';
    throw err;
  }
  return { x, y };
}
