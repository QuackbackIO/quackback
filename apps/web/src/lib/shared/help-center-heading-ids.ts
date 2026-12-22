import { createHeadingIds, type HeadingNode } from './heading-ids'

// DOMPurify removes ids that would shadow a property of document or a form.
// Collect only properties a slug can match on document, a form and their
// prototypes in Chromium, Firefox and WebKit. Use the union on server and client
// so the table of contents and the HTML agree in every browser.
const domNames = new Set(
  `
  action after all anchors animate append applets attributes autocapitalize autocomplete
  autocorrect autofocus before blur body charset children clear click close closest
  constructor contains cookie cue cuebackground dataset dir doctype domain draggable elements
  embeds encoding enctype evaluate focus fonts forms fullscreen head hidden id images
  implementation inert lang length links location matches method name nonce normalize onabort
  onanimationcancel onanimationend onanimationiteration onanimationstart onauxclick
  onbeforecopy onbeforecut onbeforeinput onbeforeload onbeforematch onbeforepaste
  onbeforetoggle onbeforexrselect onblur oncancel oncanplay oncanplaythrough onchange onclick
  onclose oncommand oncontentvisibilityautostatechange oncontextlost oncontextmenu
  oncontextrestored oncopy oncuechange oncut ondblclick ondrag ondragend ondragenter
  ondragexit ondragleave ondragover ondragstart ondrop ondurationchange onemptied onended
  onerror onfocus onfocusin onfocusout onformdata onfreeze onfullscreenchange
  onfullscreenerror ongotpointercapture oninput oninstallresult oninvalid onkeydown
  onkeypress onkeyup onload onloadeddata onloadedmetadata onloadstart onlostpointercapture
  onmousedown onmouseenter onmouseleave onmousemove onmouseout onmouseover onmouseup
  onmousewheel onmozfullscreenchange onmozfullscreenerror onpaste onpause onplay onplaying
  onpointercancel onpointerdown onpointerenter onpointerleave onpointerlockchange
  onpointerlockerror onpointermove onpointerout onpointerover onpointerrawupdate onpointerup
  onprerenderingchange onprogress onratechange onreadystatechange onreset onresize onresume
  onscroll onscrollend onscrollsnapchange onscrollsnapchanging onsearch
  onsecuritypolicyviolation onseeked onseeking onselect onselectionchange onselectstart
  onslotchange onstalled onsubmit onsuspend ontimeupdate ontoggle ontouchcancel ontouchend
  ontouchforcechange ontouchmove ontouchstart ontransitioncancel ontransitionend
  ontransitionrun ontransitionstart onvisibilitychange onvolumechange onwaiting
  onwebkitanimationend onwebkitanimationiteration onwebkitanimationstart
  onwebkitfullscreenchange onwebkitfullscreenerror onwebkitmouseforcechanged
  onwebkitmouseforcedown onwebkitmouseforceup onwebkitmouseforcewillbegin
  onwebkittransitionend onwheel open part plugins popover prefix prepend prerendering pseudo
  referrer rel remove reset role scripts scroll slot spellcheck style submit target timeline
  title translate webkitdropzone when write writeln
  `
    .trim()
    .split(/\s+/)
)

/** Article fragments are public links. Other rich-text surfaces don't ship this list. */
export function createArticleHeadingIds(headings: readonly HeadingNode[]) {
  // Claim the normal slugs first to preserve the suffixes of repeated headings.
  // slugifyHeading collapses punctuation, so no natural id can contain "--".
  const ids = createHeadingIds(headings)
  for (const [node, id] of ids) {
    if (domNames.has(id)) ids.set(node, `section--${id}`)
  }
  return ids
}
