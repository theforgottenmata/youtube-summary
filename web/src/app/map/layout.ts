export interface LayoutNode {
  id: string;
  r: number;
  /** Odhad šířky popisku pod uzlem (px). */
  labelWidth?: number;
}

export interface LayoutLink {
  source: string;
  target: string;
  strength: number;
}

export interface Placed {
  x: number;
  y: number;
}

/**
 * Jednoduché silové rozložení (deterministické, bez knihovny): odpuzování, pružiny podle příbuznosti,
 * přitažlivost ke středu a nakonec rozstrčení překryvů. Prostor pod uzlem je rezervovaný pro popisek.
 */
export function forceLayout(
  nodes: LayoutNode[],
  links: LayoutLink[],
  iterations = 400,
  labelGap = 28,
  /** Poměr šířky k výšce cílové plochy: slabší přitažlivost ve vodorovném směru rozloží uzly do šířky. */
  aspect = 1,
): Map<string, Placed> {
  const n = nodes.length;
  const pos = nodes.map((node, i) => {
    // Start na spirále: větší uzly (dřív v poli) blíž středu.
    const angle = i * 2.399963;
    const dist = 40 + 30 * Math.sqrt(i) * 3;
    return { x: Math.cos(angle) * dist * aspect, y: Math.sin(angle) * dist, vx: 0, vy: 0, r: node.r };
  });
  const index = new Map(nodes.map((node, i) => [node.id, i]));
  const springs = links
    .map((l) => ({ a: index.get(l.source), b: index.get(l.target), strength: l.strength }))
    .filter((l): l is { a: number; b: number; strength: number } => l.a !== undefined && l.b !== undefined);

  for (let step = 0; step < iterations; step++) {
    const alpha = 1 - step / iterations;
    for (let i = 0; i < n; i++) {
      const p = pos[i]!;
      for (let j = i + 1; j < n; j++) {
        const q = pos[j]!;
        let dx = q.x - p.x;
        let dy = q.y - p.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) {
          dx = 1;
          dy = 0;
          d2 = 1;
        }
        const d = Math.sqrt(d2);
        const f = (1800 * alpha) / d2 + (d < p.r + q.r + labelGap ? 0.5 : 0);
        p.vx -= (dx / d) * f;
        p.vy -= (dy / d) * f;
        q.vx += (dx / d) * f;
        q.vy += (dy / d) * f;
      }
    }
    for (const s of springs) {
      const p = pos[s.a]!;
      const q = pos[s.b]!;
      const dx = q.x - p.x;
      const dy = q.y - p.y;
      const d = Math.max(1, Math.hypot(dx, dy));
      const rest = p.r + q.r + labelGap + 30 + (1 - s.strength) * 90;
      const f = (d - rest) * 0.02 * (0.5 + s.strength) * alpha;
      p.vx += (dx / d) * f;
      p.vy += (dy / d) * f;
      q.vx -= (dx / d) * f;
      q.vy -= (dy / d) * f;
    }
    for (const p of pos) {
      p.vx -= (p.x * 0.004 * alpha) / aspect;
      p.vy -= p.y * 0.004 * alpha * aspect;
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.6;
      p.vy *= 0.6;
    }
  }
  // Rozstrčit překryvy: uzel i s popiskem je obdélník (šířka max(průměr, popisek), výška průměr + řádek).
  const boxes = nodes.map((node, i) => ({ w: Math.max(2 * pos[i]!.r, node.labelWidth ?? 0) + 10, top: pos[i]!.r + 4, bottom: pos[i]!.r + 22 }));
  for (let pass = 0; pass < 400; pass++) {
    let moved = false;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const p = pos[i]!;
        const q = pos[j]!;
        const a = boxes[i]!;
        const b = boxes[j]!;
        const overlapX = (a.w + b.w) / 2 - Math.abs(q.x - p.x);
        const overlapY = q.y >= p.y ? a.bottom + b.top - (q.y - p.y) : b.bottom + a.top - (p.y - q.y);
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        // Posun po ose s menším překryvem (rovnoměrně oběma).
        if (overlapX < overlapY) {
          const s = (q.x >= p.x ? 1 : -1) * (overlapX / 2 + 0.5);
          p.x -= s;
          q.x += s;
        } else {
          const s = (q.y >= p.y ? 1 : -1) * (overlapY / 2 + 0.5);
          p.y -= s;
          q.y += s;
        }
      }
    }
    if (!moved) break;
  }
  return new Map(nodes.map((node, i) => [node.id, { x: pos[i]!.x, y: pos[i]!.y }]));
}
