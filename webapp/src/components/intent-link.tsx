"use client";

import { type ComponentProps, useState } from "react";
import Link from "next/link";

/**
 * A wall display can show a dozen widgets and every plugin at once. Loading
 * all their routes on sight costs a round trip per destination and can leave
 * WebKit cancelling requests as the screen switches. Warm a link on mouse or
 * keyboard intent. Touch still navigates on the first tap.
 */
export default function IntentLink({
  onFocus,
  onMouseEnter,
  prefetch = null,
  ...props
}: ComponentProps<typeof Link>) {
  const [interested, setInterested] = useState(false);
  return (
    <Link
      {...props}
      prefetch={interested ? prefetch : false}
      onMouseEnter={(event) => {
        setInterested(true);
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setInterested(true);
        onFocus?.(event);
      }}
    />
  );
}
