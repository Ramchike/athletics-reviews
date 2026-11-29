export function projectX(point, slope = 0) {
  return point.x - slope * (point.y - 0.5);
}

export function suggestFinishLine({ data, width, height }, center, direction = 1) {
  const light = (x, y) => {
    const index = (y * width + x) * 4;
    return 0.21 * data[index] + 0.72 * data[index + 1] + 0.07 * data[index + 2];
  };
  const candidates = [];
  for (let slope = -0.32; slope <= 0.321; slope += 0.02) {
    for (let offset = -8; offset <= 8; offset++) {
      const line = center + offset / 100;
      let count = 0;
      let score = 0;
      for (let row = 0.56; row <= 0.96; row += 0.025) {
        const x = Math.round((line + slope * (row - 0.5)) * width);
        if (x < 4 || x >= width - 4) continue;
        const y = Math.round(row * height);
        const value = light(x, y);
        const contrast = value - Math.max(light(x - 4, y), light(x + 4, y));
        if (value >= 155 && contrast >= 22) {
          count++;
          score += Math.min(65, contrast);
        }
      }
      if (count >= 9) candidates.push({ line, slope, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;
  const other = candidates.find(candidate => Math.abs(candidate.line - best.line) > 0.035);
  if (other && other.score > best.score * 0.86) return null;
  const edges = [];
  for (let y = 0.56; y <= 0.96; y += 0.025) {
    const row = Math.round(y * height);
    const middle = Math.round((best.line + best.slope * (y - 0.5)) * width);
    if (middle < 5 || middle > width - 6 || light(middle, row) < 155) continue;
    let edge = middle;
    while (Math.abs(edge - middle) < 4 && light(edge - direction, row) >= 155) edge -= direction;
    if (Math.abs(edge - middle) < 4) edges.push((edge - direction * 0.5) / width - best.slope * (y - 0.5));
  }
  if (edges.length < 9) return null;
  edges.sort((a, b) => a - b);
  return { line: edges[Math.floor(edges.length / 2)], slope: best.slope };
}
