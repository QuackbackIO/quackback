/**
 * A Launcher card tile's picture: an optional mini card above a mini
 * launcher with its badge. Few nodes, as the page renders on the server.
 */
export function TilePicture({
  card,
}: {
  /** The mini card's outline and its text bars; `pill` is drawn in the
   *  launcher colour, like the What's new card's count. */
  card?: { outline: string; bars: string; pill?: string }
}) {
  return (
    <svg viewBox="0 0 96 64" aria-hidden="true" className="w-full rounded-md bg-muted">
      {card && <path d={card.outline} className="fill-background stroke-border" />}
      {card?.pill && <path d={card.pill} className="fill-primary" />}
      {card && <path d={card.bars} className="fill-muted-foreground/50" />}
      <circle cx="76" cy="50" r="8" className="fill-primary" />
      <circle cx="82" cy="44" r="3.5" className="fill-destructive" />
    </svg>
  )
}

/** A picture tile in a radio group. Selection shows as a filled tile; focus
 *  stays a neutral ring. */
export const TILE_CLASS =
  'flex cursor-pointer flex-col gap-1.5 rounded-xl border p-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring data-checked:border-primary data-checked:bg-primary/10 data-disabled:cursor-not-allowed data-disabled:opacity-50'
