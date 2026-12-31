import type { Genealogy, Person } from "../types";
import { computeGenerations } from "./graph";

/**
 * Layout for the network view. Two pictures share one set of nodes:
 *
 * - overview: every advisor is a hub, with their students in small rings around
 *   them, and the hubs are chained in order of generation
 * - focus: one advisor in the center and their students on concentric rings,
 *   the earliest graduates on the innermost ring
 *
 * Positions are polar around a center, so the view can turn a ring by adding
 * to its angle. All numbers are layout units; the view scales them to fit.
 */

export interface Spot {
  cx: number;
  cy: number;
  /** Distance from the center; 0 for a node that sits still. */
  radius: number;
  angle: number;
  /** Ring index, used for stagger and spin; -1 for a node that sits still. */
  ring: number;
  /** Node scale: 1 = AVATAR_RADIUS. */
  scale: number;
}

export interface RingGuide {
  radius: number;
  label: string;
  /** The year label takes the first slot, so the ring reads clockwise from it. */
  angle: number;
}

export interface HubTitle {
  id: string;
  /** Center and radius of the hub's cluster, as one large press target. */
  cx: number;
  cy: number;
  reach: number;
}

export interface NetworkLayout {
  spots: Map<string, Spot>;
  guides: RingGuide[];
  titles: HubTitle[];
  bounds: { x: number; y: number; width: number; height: number };
}

export interface NetworkIndex {
  /** Advisor id -> students, earliest graduates first, unknown years last. */
  students: Map<string, Person[]>;
  /** Student id -> advisor ids, in data order. */
  advisors: Map<string, string[]>;
  /** People with students, oldest generation first. */
  hubs: string[];
}

export const AVATAR_RADIUS = 20;

interface RingGeometry {
  first: number;
  gap: number;
  spacing: number;
}

const ROOMY: RingGeometry = { first: 140, gap: 84, spacing: 78 };
const COMPACT: RingGeometry = { first: 74, gap: 47, spacing: 45 };
const CLUSTER: RingGeometry = { first: 46, gap: 22, spacing: 21 };

const TOP = -Math.PI / 2;
const TURN = Math.PI * 2;

export function indexNetwork(data: Genealogy): NetworkIndex {
  const people = new Map(data.people.map((p) => [p.id, p]));
  const students = new Map<string, Person[]>();
  const advisors = new Map<string, string[]>();
  for (const r of data.relationships) {
    const student = people.get(r.studentId);
    if (!student) continue;
    students.set(r.advisorId, [...(students.get(r.advisorId) ?? []), student]);
    advisors.set(r.studentId, [...(advisors.get(r.studentId) ?? []), r.advisorId]);
  }
  for (const list of students.values()) {
    list.sort(
      (a, b) =>
        (a.year ?? Number.MAX_SAFE_INTEGER) - (b.year ?? Number.MAX_SAFE_INTEGER) ||
        a.name.localeCompare(b.name),
    );
  }
  const generations = computeGenerations(data);
  const hubs = [...students.keys()].sort(
    (a, b) => (generations.get(a) ?? 0) - (generations.get(b) ?? 0),
  );
  return { students, advisors, hubs };
}

/** How many nodes fit on a ring without touching. */
function capacity(geometry: RingGeometry, ring: number): number {
  return Math.floor((TURN * (geometry.first + ring * geometry.gap)) / geometry.spacing);
}

export interface Band {
  ring: number;
  people: Person[];
}

/**
 * Split students into rings without ever splitting a graduation year. Uses as
 * few rings as will fit and, among those, the split with the evenest spacing.
 * `reserved` slots per ring are kept free for the year label.
 */
export function bandsByYear(
  people: Person[],
  geometry: RingGeometry,
  reserved: number,
): Band[] {
  if (people.length === 0) return [];
  const years: Person[][] = [];
  for (const person of people) {
    const last = years[years.length - 1];
    if (last && last[0]!.year === person.year) last.push(person);
    else years.push([person]);
  }

  // Best split of years[from..] over rings[ring..outer]: lowest peak crowding.
  const split = (outer: number, start: number) => {
    const memo = new Map<string, { peak: number; ends: number[] } | null>();
    const best = (from: number, ring: number): { peak: number; ends: number[] } | null => {
      if (from === years.length) return ring > outer ? { peak: 0, ends: [] } : null;
      if (ring > outer) return null;
      const key = `${from}/${ring}`;
      const known = memo.get(key);
      if (known !== undefined) return known;
      let found: { peak: number; ends: number[] } | null = null;
      let count = reserved;
      for (let end = from + 1; end <= years.length; end += 1) {
        count += years[end - 1]!.length;
        const crowding = count / capacity(geometry, ring);
        if (crowding > 1) break;
        const rest = best(end, ring + 1);
        if (!rest) continue;
        const peak = Math.max(crowding, rest.peak);
        if (!found || peak < found.peak) found = { peak, ends: [end, ...rest.ends] };
      }
      memo.set(key, found);
      return found;
    };
    return best(0, start);
  };

  for (let outer = 0; ; outer += 1) {
    for (let start = 0; start <= outer; start += 1) {
      const result = split(outer, start);
      if (!result) continue;
      let from = 0;
      return result.ends.map((end, i) => {
        const band = { ring: start + i, people: years.slice(from, end).flat() };
        from = end;
        return band;
      });
    }
  }
}

function bandLabel(people: Person[], unknownYear: string): string {
  const years = people.map((p) => p.year).filter((y): y is number => y != null);
  if (years.length === 0) return unknownYear;
  const first = years[0]!;
  const last = years[years.length - 1]!;
  return first === last ? String(first) : `${first}–${last}`;
}

export function layoutFocus(
  index: NetworkIndex,
  focusId: string,
  compact: boolean,
  unknownYear: string,
): NetworkLayout {
  const geometry = compact ? COMPACT : ROOMY;
  const spots = new Map<string, Spot>();
  const guides: RingGuide[] = [];
  // A year label is wider than a face, so it takes the room of two.
  const reserved = 2;
  const still = { radius: 0, angle: 0, ring: -1 };
  spots.set(focusId, { cx: 0, cy: 0, ...still, scale: compact ? 1.5 : 2 });

  let reach = geometry.first;
  for (const { ring, people } of bandsByYear(index.students.get(focusId) ?? [], geometry, reserved)) {
    const radius = geometry.first + ring * geometry.gap;
    const step = TURN / (people.length + reserved);
    reach = radius;
    guides.push({ radius, label: bandLabel(people, unknownYear), angle: TOP });
    people.forEach((person, i) => {
      spots.set(person.id, {
        cx: 0,
        cy: 0,
        radius,
        angle: TOP + step * (i + (reserved + 1) / 2),
        ring: guides.length - 1,
        scale: index.students.has(person.id) ? 1.1 : 1,
      });
    });
  }

  // Their own advisor waits in the corner outside the rings, one press away.
  (index.advisors.get(focusId) ?? []).forEach((id, i) => {
    const distance = reach + (compact ? 58 : 112);
    // Low enough in the corner to stay clear of the button above it.
    const lean = compact ? 0.25 : 0.22;
    const angle = Math.PI * (i % 2 === 0 ? 1 + lean : 2 - lean);
    spots.set(id, {
      cx: Math.cos(angle) * distance,
      cy: Math.sin(angle) * distance,
      ...still,
      scale: 1.25,
    });
  });

  const edge = reach + AVATAR_RADIUS + 6;
  const names = compact ? 0 : 26;
  return {
    spots,
    guides,
    titles: [],
    bounds: { x: -edge, y: -edge, width: edge * 2, height: edge * 2 + names },
  };
}

const TITLE_HEIGHT = 52;

export function layoutOverview(index: NetworkIndex, wide: boolean): NetworkLayout {
  const spots = new Map<string, Spot>();
  const titles: HubTitle[] = [];
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let along = 0;

  index.hubs.forEach((id, i) => {
    const members = (index.students.get(id) ?? []).filter((p) => !index.students.has(p.id));
    const bands = bandsByYear(members, CLUSTER, 0);
    const outer = bands[bands.length - 1];
    const reach = outer ? CLUSTER.first + outer.ring * CLUSTER.gap + 10 : 32;
    const sway = (i % 2 === 0 ? -1 : 1) * (wide ? 44 : 26);
    const cx = wide ? along + reach : sway;
    const cy = wide ? sway : along + TITLE_HEIGHT + reach;
    along += reach * 2 + (wide ? 44 : TITLE_HEIGHT + 14);

    spots.set(id, { cx, cy, radius: 0, angle: 0, ring: -1, scale: 1.35 });
    for (const { ring, people } of bands) {
      people.forEach((person, n) => {
        // A co-advised student stays with the advisor who claimed them first.
        if (spots.has(person.id)) return;
        spots.set(person.id, {
          cx,
          cy,
          radius: CLUSTER.first + ring * CLUSTER.gap,
          angle: TOP + (TURN / people.length) * n,
          ring,
          scale: 0.42,
        });
      });
    }
    titles.push({ id, cx, cy, reach });
    const half = Math.max(reach, 74);
    x0 = Math.min(x0, cx - half);
    x1 = Math.max(x1, cx + half);
    y0 = Math.min(y0, cy - reach - TITLE_HEIGHT);
    y1 = Math.max(y1, cy + reach);
  });

  return { spots, guides: [], titles, bounds: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } };
}
