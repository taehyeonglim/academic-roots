import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { initials, resolvePhoto } from "../lib/avatar";
import {
  AVATAR_RADIUS,
  indexNetwork,
  layoutFocus,
  layoutOverview,
  type NetworkIndex,
  type NetworkLayout,
} from "../lib/radial";
import { strings } from "../strings";
import type { Genealogy, Person } from "../types";

interface Props {
  data: Genealogy;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}

/** Where a node is on screen right now, in pixels. */
interface Place {
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

const ARRIVE_MS = 900;
const RING_STAGGER_MS = 260;
const SWIRL = 1.1;
/** One full turn of the innermost ring; each ring outside it is slower. */
const TURN_MS = 200_000;
const PADDING = { top: 66, right: 14, bottom: 46, left: 14 };
/** Open rings leave the corners free, so buttons there need no extra room. */
const RING_PADDING = 14;
/** Room above the rings for the name that does not fit inside them on a phone. */
const COMPACT_TITLE = 116;
/** The bottom left corner the legend covers, margins included. */
const LEGEND = { width: 216, height: 160 };
/** How far open rings may move over to stay clear of the legend. */
const LEGEND_SHIFT = 60;
/** How far a name reaches past its ring's bounds, in layout units. */
const NAME_REACH = 37;

const ease = (t: number) => 1 - (1 - t) ** 3;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The advisor whose rings a person belongs in: their own if they have students. */
function hubFor(index: NetworkIndex, id: string): string | null {
  if (index.students.has(id)) return id;
  return index.advisors.get(id)?.[0] ?? null;
}

function useReducedMotion(): boolean {
  const query = "(prefers-reduced-motion: reduce)";
  const [reduced, setReduced] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  return reduced;
}

function splitName(name: string): [string, string] {
  const parts = name.split(/\s+/);
  const suffix = /^(jr|sr|i{2,3}|iv)\.?$/i.test(parts[parts.length - 1] ?? "") ? parts.pop() : null;
  const last = [parts.pop(), suffix].filter(Boolean).join(" ");
  return [parts.join(" "), last];
}

function describe(person: Person): string {
  return [person.name, person.degree, person.year].filter(Boolean).join(", ");
}

export function NetworkGraph({ data, selectedId, onSelect }: Props) {
  const index = useMemo(() => indexNetwork(data), [data]);
  // Reading order for keyboard and screen readers: earliest graduates first.
  const people = useMemo(
    () => [...data.people].sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999)),
    [data],
  );

  const [focusId, setFocusId] = useState<string | null>(() =>
    selectedId ? hubFor(index, selectedId) : null,
  );
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const reducedMotion = useReducedMotion();

  // A person picked elsewhere (the panel, the other view) brings up their rings.
  const [seenSelection, setSeenSelection] = useState(selectedId);
  if (selectedId !== seenSelection) {
    setSeenSelection(selectedId);
    if (selectedId) {
      const visible =
        focusId !== null &&
        !index.students.has(selectedId) &&
        (index.advisors.get(selectedId) ?? []).includes(focusId);
      if (!visible) setFocusId(hubFor(index, selectedId));
    }
  }

  const compact = Math.min(size.width, size.height) < 620;
  const wide = size.width > size.height * 1.1;
  const layout = useMemo<NetworkLayout>(
    () =>
      focusId
        ? layoutFocus(index, focusId, compact, strings.networkUnknownYear)
        : layoutOverview(index, wide),
    [index, focusId, compact, wide],
  );

  /** Where the layout sits on the stage, and whether it leaves the legend its corner. */
  const fit = useMemo(() => {
    const { bounds } = layout;
    const top = !focusId ? PADDING.top : compact ? COMPACT_TITLE : RING_PADDING;
    const bottom = focusId && !compact ? RING_PADDING : PADDING.bottom;
    const room = {
      width: size.width - PADDING.left - PADDING.right,
      height: size.height - top - bottom,
    };
    const zoom = Math.max(
      0.1,
      Math.min(room.width / bounds.width, room.height / bounds.height, focusId ? 1.25 : 1.7),
    );
    const spare = (room.width - bounds.width * zoom) / 2;
    const shift = focusId && !compact ? Math.max(0, Math.min(LEGEND_SHIFT, spare - 24)) : 0;
    const originX = PADDING.left + room.width / 2 - (bounds.x + bounds.width / 2) * zoom + shift;
    const originY = top + room.height / 2 - (bounds.y + bounds.height / 2) * zoom;
    const toLegend = Math.hypot(
      Math.max(0, originX - LEGEND.width),
      Math.max(0, size.height - LEGEND.height - originY),
    );
    const legendFits =
      !compact && (!focusId || toLegend > (bounds.width / 2 + NAME_REACH) * zoom);
    return { zoom, originX, originY, legendFits };
  }, [layout, size, focusId, compact]);

  const stageRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, SVGGElement>());
  const edgeRefs = useRef<(SVGLineElement | null)[]>([]);
  const guideRefs = useRef<(SVGCircleElement | null)[]>([]);
  const guideLabelRefs = useRef<(SVGGElement | null)[]>([]);
  const titleRefs = useRef<(SVGGElement | null)[]>([]);
  const places = useRef(new Map<string, Place>());
  const spin = useRef<number[]>([]);
  const shown = useRef<{ layout: NetworkLayout; size: typeof size } | null>(null);
  const move = useRef({ from: new Map<string, Place>(), start: 0, animate: false });

  useLayoutEffect(() => {
    const stage = stageRef.current!;
    const measure = () => setSize({ width: stage.clientWidth, height: stage.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  const tipId = hoverId ?? selectedId;
  // Rings hold still while someone is reaching for, or reading about, a person.
  const resting =
    paused || reducedMotion || hoverId !== null || (selectedId !== null && selectedId !== focusId);

  useLayoutEffect(() => {
    if (size.width === 0 || size.height === 0) return;

    const { zoom, originX, originY } = fit;

    if (shown.current?.layout !== layout) {
      // Only a change of picture is animated; a resize just redraws.
      const resized = shown.current !== null && shown.current.size !== size;
      const from = new Map(places.current);
      // Newcomers come out of their advisor, wherever that advisor stands now.
      for (const [id, spot] of layout.spots) {
        const now = from.get(id);
        if (now && now.opacity > 0.05) continue;
        const advisor = index.advisors.get(id)?.find((a) => layout.spots.has(a));
        const hub = advisor ? from.get(advisor) : undefined;
        from.set(id, {
          x: hub?.x ?? originX + spot.cx * zoom,
          y: hub?.y ?? originY + spot.cy * zoom,
          scale: 0.2 * zoom,
          opacity: 0,
        });
      }
      move.current = {
        from,
        start: performance.now(),
        animate: !reducedMotion && !resized,
      };
      spin.current = [];
    }
    shown.current = { layout, size };

    let frame = 0;
    let before = performance.now();

    const draw = (now: number) => {
      const elapsed = Math.max(0, now - move.current.start);
      const { from, animate } = move.current;
      let settled = true;
      const progress = (ring: number) => {
        if (!animate) return 1;
        const delay = focusId ? Math.max(0, ring) * RING_STAGGER_MS : 0;
        const t = Math.min(1, Math.max(0, (elapsed - delay) / ARRIVE_MS));
        if (t < 1) settled = false;
        return ease(t);
      };

      const step = Math.min(64, now - before);
      before = now;
      if (!resting) {
        for (let ring = 0; ring < 12; ring += 1) {
          const speed = (Math.PI * 2) / (TURN_MS * (1 + ring * 0.35));
          spin.current[ring] = (spin.current[ring] ?? 0) + speed * step;
        }
      }

      for (const person of people) {
        const spot = layout.spots.get(person.id);
        const start = from.get(person.id);
        const node = nodeRefs.current.get(person.id);
        if (!node) continue;
        let place: Place;
        if (spot) {
          const t = progress(spot.ring);
          const swirl = focusId && spot.ring >= 0 ? (1 - t) * SWIRL : 0;
          const angle = spot.angle + (spin.current[spot.ring] ?? 0) - swirl;
          const target = {
            x: originX + (spot.cx + Math.cos(angle) * spot.radius) * zoom,
            y: originY + (spot.cy + Math.sin(angle) * spot.radius) * zoom,
            scale: spot.scale * zoom,
          };
          place = start
            ? {
                x: mix(start.x, target.x, t),
                y: mix(start.y, target.y, t),
                scale: mix(start.scale, target.scale, t),
                opacity: mix(start.opacity, 1, Math.min(1, t * 1.6)),
              }
            : { ...target, opacity: 1 };
        } else {
          const t = Math.min(1, progress(0) * 2);
          place = start
            ? { ...start, opacity: mix(start.opacity, 0, t) }
            : { x: originX, y: originY, scale: 0.2, opacity: 0 };
        }
        places.current.set(person.id, place);
        node.setAttribute(
          "transform",
          `translate(${place.x.toFixed(2)} ${place.y.toFixed(2)}) scale(${place.scale.toFixed(4)})`,
        );
        node.style.opacity = place.opacity.toFixed(3);
        node.style.visibility = place.opacity < 0.01 ? "hidden" : "visible";
      }

      data.relationships.forEach((r, i) => {
        const line = edgeRefs.current[i];
        const a = places.current.get(r.advisorId);
        const b = places.current.get(r.studentId);
        if (!line || !a || !b) return;
        line.setAttribute("x1", a.x.toFixed(1));
        line.setAttribute("y1", a.y.toFixed(1));
        line.setAttribute("x2", b.x.toFixed(1));
        line.setAttribute("y2", b.y.toFixed(1));
        line.style.opacity = Math.min(a.opacity, b.opacity).toFixed(3);
      });

      layout.guides.forEach((guide, i) => {
        const t = progress(i);
        const circle = guideRefs.current[i];
        const label = guideLabelRefs.current[i];
        const radius = guide.radius * zoom * mix(0.7, 1, t);
        if (circle) {
          circle.setAttribute("cx", originX.toFixed(1));
          circle.setAttribute("cy", originY.toFixed(1));
          circle.setAttribute("r", radius.toFixed(1));
          circle.style.opacity = t.toFixed(3);
        }
        if (label) {
          const angle = guide.angle + (spin.current[i] ?? 0) - (1 - t) * SWIRL;
          const x = originX + Math.cos(angle) * radius;
          const y = originY + Math.sin(angle) * radius;
          // Lying along its ring, a label never reaches into the rings beside it.
          const lean = Math.atan(-Math.cos(angle) / (Math.sin(angle) || 1e-6));
          label.setAttribute(
            "transform",
            `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${((lean * 180) / Math.PI).toFixed(2)})`,
          );
          label.style.opacity = t.toFixed(3);
        }
      });

      layout.titles.forEach((title, i) => {
        const group = titleRefs.current[i];
        if (!group) return;
        const [target, text] = [group.children[0], group.children[1]];
        target?.setAttribute("cx", (originX + title.cx * zoom).toFixed(1));
        target?.setAttribute("cy", (originY + title.cy * zoom).toFixed(1));
        target?.setAttribute("r", (title.reach * zoom).toFixed(1));
        text?.setAttribute(
          "transform",
          `translate(${(originX + title.cx * zoom).toFixed(1)} ${(originY + (title.cy - title.reach) * zoom - 24).toFixed(1)})`,
        );
        group.style.opacity = progress(0).toFixed(3);
      });

      const tip = tipRef.current;
      const anchor = tipId ? places.current.get(tipId) : undefined;
      if (tip && anchor) {
        const lift = AVATAR_RADIUS * anchor.scale * 1.2 + 8;
        const half = tip.offsetWidth / 2 + 6;
        const x = Math.min(size.width - half, Math.max(half, anchor.x));
        tip.style.transform = `translate(${x.toFixed(1)}px, ${(anchor.y - lift).toFixed(1)}px) translate(-50%, -100%)`;
        tip.style.opacity = anchor.opacity < 0.5 ? "0" : "1";
      }

      if (!settled || !resting) frame = requestAnimationFrame(draw);
    };

    draw(before);
    return () => cancelAnimationFrame(frame);
  }, [layout, fit, size, focusId, resting, reducedMotion, tipId, index, people, data]);

  const open = (id: string) => {
    if (index.students.has(id) && id !== focusId) {
      setFocusId(id);
      // On a phone the details sheet would cover the rings they just asked for.
      onSelect(compact ? null : id);
      return;
    }
    if (!focusId) setFocusId(hubFor(index, id));
    onSelect(id);
  };

  const showEveryone = () => {
    setFocusId(null);
    setHoverId(null);
    onSelect(null);
  };

  const onNodeKey = (event: KeyboardEvent, id: string) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open(id);
  };

  const tipPerson = tipId ? data.people.find((p) => p.id === tipId) : undefined;
  const showTip =
    tipPerson !== undefined && layout.spots.has(tipPerson.id) && tipPerson.id !== focusId;
  const dimming = selectedId !== null && selectedId !== focusId && focusId !== null;

  return (
    <div
      ref={stageRef}
      className={`network ${focusId ? "is-focus" : "is-overview"} ${compact ? "is-compact" : ""} ${fit.legendFits ? "" : "covers-legend"} ${dimming ? "is-dimming" : ""}`}
    >
      <svg
        className="network-svg"
        width={size.width}
        height={size.height}
        role="group"
        aria-label={strings.networkLabel}
      >
        <defs>
          <clipPath id="network-avatar">
            <circle r={AVATAR_RADIUS - 1} />
          </clipPath>
        </defs>
        <rect
          className="network-ground"
          width={size.width}
          height={size.height}
          onClick={() => onSelect(null)}
        />

        <g key={focusId ?? "everyone"}>
          {layout.guides.map((guide, i) => (
            <circle
              key={guide.radius}
              className="network-guide"
              ref={(el) => {
                guideRefs.current[i] = el;
              }}
            />
          ))}
          {layout.titles.map((title, i) => (
            <g
              key={title.id}
              className="network-hub"
              ref={(el) => {
                titleRefs.current[i] = el;
              }}
              onClick={() => open(title.id)}
            >
              <circle className="network-hub-area" />
              <g textAnchor="middle">
                <text className="network-hub-name">
                  {data.people.find((p) => p.id === title.id)?.name}
                </text>
                <text className="network-hub-count" y={15}>
                  {strings.networkStudentCount(index.students.get(title.id)?.length ?? 0)}
                </text>
              </g>
            </g>
          ))}
        </g>

        <g className="network-edges">
          {data.relationships.map((r, i) => {
            const active =
              tipId !== null &&
              tipId !== focusId &&
              (r.studentId === tipId || r.advisorId === tipId);
            return (
              <line
                key={`${r.advisorId}->${r.studentId}`}
                className={`network-edge ${active ? "is-active" : ""}`}
                strokeDasharray={
                  r.confidence === "unverified" ? "2 5" : r.type === "co-advisor" ? "9 5" : undefined
                }
                ref={(el) => {
                  edgeRefs.current[i] = el;
                }}
              />
            );
          })}
        </g>

        <g key={`labels-${focusId ?? "everyone"}`} className="network-years" aria-hidden="true">
          {layout.guides.map((guide, i) => {
            const width = guide.label.length * (compact ? 6 : 6.6) + 14;
            return (
              <g
                key={guide.radius}
                ref={(el) => {
                  guideLabelRefs.current[i] = el;
                }}
              >
                <rect x={-width / 2} y={-10} width={width} height={20} rx={10} />
                <text textAnchor="middle" y={4}>
                  {guide.label}
                </text>
              </g>
            );
          })}
        </g>

        {people.map((person) => {
          const spot = layout.spots.get(person.id);
          const isHub = index.students.has(person.id);
          const isCenter = person.id === focusId;
          const isAdvisor = focusId !== null && !isCenter && spot?.ring === -1;
          const reachable = spot !== undefined && (focusId !== null || isHub);
          const classes = ["network-node"];
          if (isHub) classes.push("is-hub");
          if (person.role === "anchor") classes.push("is-anchor");
          if (isCenter) classes.push("is-center");
          if (person.confidence === "unverified") classes.push("is-unverified");
          if (person.id === selectedId) classes.push("is-selected");
          if (person.id === hoverId) classes.push("is-hovered");
          const [first, last] = splitName(person.name);
          return (
            <g
              key={person.id}
              className={classes.join(" ")}
              ref={(el) => {
                if (el) nodeRefs.current.set(person.id, el);
                else nodeRefs.current.delete(person.id);
              }}
              role="button"
              tabIndex={reachable ? 0 : -1}
              aria-hidden={reachable ? undefined : true}
              aria-label={
                isHub && !isCenter ? strings.networkOpen(person.name) : describe(person)
              }
              onClick={() => open(person.id)}
              onKeyDown={(event) => onNodeKey(event, person.id)}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setHoverId(person.id);
              }}
              onPointerLeave={() => setHoverId(null)}
              onFocus={(event) => {
                if (event.currentTarget.matches(":focus-visible")) setHoverId(person.id);
              }}
              onBlur={() => setHoverId(null)}
            >
              <circle className="network-hit" r={AVATAR_RADIUS + 5} />
              <g className="network-avatar">
                {isCenter && <circle className="network-halo" r={AVATAR_RADIUS + 4} />}
                <circle className="network-disc" r={AVATAR_RADIUS} />
                {person.photo ? (
                  <image
                    href={resolvePhoto(person.photo)}
                    x={-AVATAR_RADIUS}
                    y={-AVATAR_RADIUS}
                    width={AVATAR_RADIUS * 2}
                    height={AVATAR_RADIUS * 2}
                    preserveAspectRatio="xMidYMid slice"
                    clipPath="url(#network-avatar)"
                  />
                ) : (
                  <text className="network-initials" textAnchor="middle" y={4.5}>
                    {initials(person.name)}
                  </text>
                )}
                <circle className="network-rim" r={AVATAR_RADIUS} />
              </g>
              {focusId && spot && !isCenter && (!compact || isAdvisor) && (
                <text className="network-name" textAnchor="middle" y={compact ? -AVATAR_RADIUS - 18 : AVATAR_RADIUS + 14}>
                  <tspan x={0}>{first}</tspan>
                  <tspan x={0} dy={13}>
                    {last}
                  </tspan>
                </text>
              )}
              {isCenter && !compact && (
                <text className="network-center-name" textAnchor="middle" y={AVATAR_RADIUS + 11}>
                  <tspan x={0}>{first}</tspan>
                  <tspan x={0} dy={8}>
                    {last}
                  </tspan>
                  <tspan x={0} dy={8} className="network-center-count">
                    {strings.networkStudentCount(index.students.get(person.id)?.length ?? 0)}
                  </tspan>
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {showTip && (
        <div ref={tipRef} className="network-tip" aria-hidden="true">
          <strong>{tipPerson.name}</strong>
          <span>{[tipPerson.degree, tipPerson.year].filter(Boolean).join(" · ")}</span>
        </div>
      )}

      {focusId && (
        <button type="button" className="stage-button network-back" onClick={showEveryone}>
          {strings.networkBack}
        </button>
      )}
      {focusId && compact && (
        <p className="network-title">
          <strong>{data.people.find((p) => p.id === focusId)?.name}</strong>
          <span>{strings.networkStudentCount(index.students.get(focusId)?.length ?? 0)}</span>
        </p>
      )}
      <p className="network-caption">
        {focusId ? strings.networkRingsHint : strings.networkOverviewHint}
      </p>
      {!reducedMotion && (
        <button
          type="button"
          className="stage-button network-pause"
          onClick={() => setPaused((p) => !p)}
        >
          {paused ? strings.networkResume : strings.networkPause}
        </button>
      )}
    </div>
  );
}
