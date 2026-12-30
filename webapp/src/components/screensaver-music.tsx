"use client";

import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";
import { NowPlaying, useIdleMusic } from "@/components/media/now-playing";

/** The card as it was drawn: this wide, with text of 20px. */
const WIDTH = 474;
const EM = 20;
const MIN_WIDTH = 320;
const EDGE = 48;
/** Between the card and what stands beside it. */
const BESIDE = 24;
/** Under a news list: its heading and its first headline keep their place. */
const NEWS_HEAD = 130;

interface Place {
  /** `flow`: in the stack between the clock and the events, which make room. */
  how: "flow" | "right" | "free";
  left?: number;
  bottom: number;
  width: number;
  height: number;
}

/** Where a block stands and how large it is, without the burn-in drift and the slide-in. */
const box = (el: HTMLElement) => ({ left: el.offsetLeft, top: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });

/**
 * What plays, on the built-in screensaver. On a portrait screen it stands on
 * the right above the clock, beside the events, or in their stack where the
 * screen is too narrow for both. On a landscape one it stands in the middle
 * between the clock and the events, or above the clock when there is no room.
 */
export function ScreensaverMusic({ wide, large, clock, events, weather, news, style, onCard }: {
  /** The clock and the events stand in opposite corners. */
  wide: boolean;
  /** Large details: a wider events column, and more room between the sections. */
  large: boolean;
  clock: RefObject<HTMLDivElement | null>;
  events: RefObject<HTMLDivElement | null>;
  weather: RefObject<HTMLDivElement | null>;
  /** There is a news list at the top left. */
  news: boolean;
  style: CSSProperties;
  /** The card's element while there is one: the lists around it keep clear of it. */
  onCard: (el: HTMLDivElement | null) => void;
}) {
  const music = useIdleMusic();
  const plays = music.list.length > 0;
  const [place, setPlace] = useState<Place | null>(null);
  useLayoutEffect(() => {
    if (!plays) return;
    const measure = () => {
      const clockEl = clock.current;
      const parent = clockEl?.offsetParent as HTMLElement | null;
      if (!clockEl || !parent) return;
      const time = box(clockEl);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const eventsWidth = rem * (large ? 36 : 24);
      const gap = rem * (large ? 2.5 : 1.5);
      const sky = weather.current && weather.current.offsetHeight > 0 ? box(weather.current) : null;
      /** The lowest thing above a card that spans these columns. */
      const roof = (left: number, right: number) =>
        sky && left < sky.left + sky.width && right > sky.left ? sky.top + sky.height + gap : EDGE + 32;
      let next: Place;
      if (wide) {
        const list = events.current && events.current.offsetHeight > 0 ? box(events.current) : null;
        const end = list ? list.left - BESIDE : parent.clientWidth - EDGE;
        const start = time.left + time.width + BESIDE;
        const floor = parent.clientHeight - time.top - time.height;
        if (end - start >= MIN_WIDTH) {
          const width = Math.min(WIDTH, end - start);
          const left = Math.max(start, Math.min(end - width, (parent.clientWidth - width) / 2));
          next = { how: "free", left, bottom: floor, width, height: time.top + time.height - roof(left, left + width) };
        } else {
          const width = Math.min(WIDTH, end - EDGE);
          const top = Math.max(roof(EDGE, EDGE + width), news ? EDGE + NEWS_HEAD : 0);
          next = { how: "free", left: EDGE, bottom: parent.clientHeight - time.top + gap, width, height: time.top - gap - top };
        }
      } else {
        const beside = parent.clientWidth - eventsWidth - BESIDE;
        const width = Math.min(WIDTH, beside >= MIN_WIDTH ? beside : parent.clientWidth);
        const foot = parent.offsetTop + parent.clientHeight - time.height - gap;
        const right = parent.offsetLeft + parent.clientWidth;
        next = beside >= MIN_WIDTH
          ? { how: "right", bottom: time.height + gap, width, height: foot - roof(right - width, right) }
          : { how: "flow", bottom: 0, width, height: window.innerHeight * 0.36 };
      }
      setPlace((was) => (was && JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    for (const el of [clock.current, events.current, weather.current]) if (el) ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [plays, wide, large, news, clock, events, weather]);

  if (!plays || !place) return null;
  return (
    <div
      ref={onCard}
      data-saver-block="music"
      className={`${place.how === "flow" ? "" : "absolute"} ${place.how === "right" ? "right-0" : ""} screensaver-slide-up`}
      style={{ width: place.width, ...(place.how === "flow" ? {} : { left: place.left, bottom: place.bottom }), ...style }}
    >
      <NowPlaying music={music} width={place.width} height={place.height} em={Math.min(EM, Math.max(16, (place.width / WIDTH) * EM))} label={large ? "large" : "normal"} />
    </div>
  );
}
