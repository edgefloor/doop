/* What the editor and a frame's runtime say to each other: every `tondo:*`
   message, in both directions, with the fields it carries. Both sides
   compile against these maps (src/lib/frameBridge.ts sends and listens for
   the editor, commands.ts and the other runtime modules answer), so a
   misspelt name or a renamed field is a type error on the side that got it
   wrong, not a reply that is quietly undefined.

   - FrameRequests: the editor asks, the runtime answers `tondo:<name>-result`
     with the request's reqId (frameBridge's `askFrameWindow`).
   - FrameCommands: the editor tells the runtime, nothing comes back.
   - FrameEvents: the runtime tells the editor on its own.
   - RuntimePortMessage: keys, wheels, saves and a mouse's side buttons, which travel over the
     private port (channel.ts), never as window messages.

   Types only: nothing here is in the runtime's bundle. */

import type { Interaction, SideButtonStep } from '../../shared/prototype'
import type { StorageChange } from '../../shared/prototypeStorage'
import type {
  ElementInfo,
  ElementMeasure,
  FrameFill,
  GeometryEdit,
  HandoffInfo,
  InspectedLayer,
  LayoutDrop,
  PanelEditPhase,
  PickedLayerEdit,
  PlacementOrigin,
  ScannedHotspot,
  StylePatch,
} from '../lib/frameBridge'
import type { DropTarget, FlowPlacement } from '../lib/layers'
import type { TextFormatCommand, TextFormatState } from '../lib/richText'
import type { DrawingHit, HitInfo, HoverHit } from './hit'
import type { ImageCropQuery, ImageCropTarget } from './images'
import type { PathInfo, PathQuery } from './paths'
import type { StyleSample } from '../lib/repeatStyle'
import type { PreviewStatus } from './previewReady'
import type { Rect, Size } from './types'

/** a message with nothing besides its type */
type NoFields = Record<never, never>

/** the editor's layers picked in this frame, one selector or a multi-pick's
 *  list, which tell the runtime how deep in its groups a point lands */
type Picked = { selected?: string | string[] }

/** a request's id, echoed by its reply: frameBridge numbers its own, the prototype player names some */
export type ReqId = number | string

export interface FrameRequests {
  'tondo:repeat-style': {
    send: { id: number } & (
      | { phase: 'read'; selectors: string[]; properties: string[] }
      | { phase: 'preview' | 'apply'; source: string; targets: { selector: string; styles: Record<string, string> }[] }
      | { phase: 'cancel' }
    )
    reply: { ok: boolean; previewUnavailable?: boolean; samples?: (StyleSample | null)[] }
  }
  /** the element summary the Design panel shows */
  'tondo:inspect': { send: { selector: string }; reply: { info: ElementInfo | null } }
  /** Copyable computed CSS for handoff, independent of the editable selection. */
  'tondo:handoff': { send: { selector: string }; reply: { info: HandoffInfo | null } }
  /** the frame's own fill: what its root paints */
  'tondo:root-fill': { send: NoFields; reply: { fill: FrameFill | null } }
  /** computed values, a text run's own where asked (what ⌥⌘C copies) */
  'tondo:computed': {
    send: { selector: string; properties: string[]; fromTextRun: boolean }
    reply: { values: Record<string, string> | null }
  }
  /** every pending save sent; answered over the private port, after those saves */
  'tondo:settle': { send: NoFields; reply: NoFields }
  /** Read the cascade without modifying the live layer or scheduling a save. */
  'tondo:style-priority': {
    send: { selector: string; instanceId: string; part: string; name: string; value: string }
    reply: { important: boolean | null }
  }
  'tondo:part-preview': {
    send: { targets: PickedLayerEdit[]; phase: Exclude<PanelEditPhase, 'read'> }
    reply: { info?: ElementInfo | null; patches?: StylePatch[] }
  }
  'tondo:style': {
    send: { selector: string; styles: StylePatch; uniformText: boolean }
    reply: { ok: boolean; info: ElementInfo | null }
  }
  'tondo:replace-image': {
    send: { selector: string; image: NonNullable<ElementInfo['image']>; url: string }
    reply: { ok: boolean; info: ElementInfo | null }
  }
  'tondo:nudge': { send: { selectors: string[]; dx: number; dy: number }; reply: { ok: boolean } }
  /** a Design panel edit across every picked layer, read back per layer except on begin and preview */
  'tondo:design-selection': {
    send: { targets: PickedLayerEdit[]; phase: PanelEditPhase }
    reply: { layers?: InspectedLayer[] }
  }
  'tondo:geometry': { send: { selector: string; edit: GeometryEdit }; reply: { ok: boolean; info: ElementInfo | null } }
  /** a scrub previewed locally, then saved once or put back */
  'tondo:style-gesture': {
    send: { selector: string; phase: 'begin' | 'commit' | 'cancel'; followers: string[] }
    reply: { info: ElementInfo | null }
  }
  /** show this document; `basis` is the edit a document built from one of the runtime's own was made from */
  'tondo:html': {
    send: { html: string; basis?: number; boundedImages?: boolean; restartOnScriptChange?: boolean }
    reply: { outdated?: true; restart?: true }
  }
  /** with `selectors`, whole layers (answered with their selectors afterwards); without, the edited text's selection */
  'tondo:text-format': {
    send: { command: TextFormatCommand; selectors?: string[] }
    reply: { selectors: string[] | null }
  }
  /** a wheel over a cover laid on the frame: the document scrolls as if it had it */
  'tondo:scroll-by': { send: { dx: number; dy: number }; reply: NoFields }
  /** the Layers panel's rename; `elementId` stamps the id the saved document gave it, null takes it off */
  'tondo:rename': {
    send: { selector: string; name: string | null; elementId?: string | null }
    reply: { ok: boolean }
  }
  'tondo:visibility': { send: { selector: string; hidden: boolean }; reply: { ok: boolean } }
  'tondo:lock': { send: { selector: string; locked: boolean }; reply: { ok: boolean } }
  /** `handoff` reads the rendered element even under a lock, bypassing editor grouping. */
  'tondo:probe': {
    send: { x: number; y: number; grouped?: boolean; handoff?: boolean } & Picked
    reply: { hit: HitInfo | null }
  }
  'tondo:link-hit': { send: { x: number; y: number }; reply: { href: string | null } }
  /** a double-click: the layer one level into a picked group */
  'tondo:enter-group': { send: { x: number; y: number } & Picked; reply: { hit: HitInfo | null } }
  'tondo:context-hit': { send: { x: number; y: number } & Picked; reply: { hit: HitInfo | null } }
  'tondo:drawing-hit': {
    send: { x: number; y: number; standalone?: boolean } & Picked
    reply: { hit: DrawingHit | null }
  }
  'tondo:move-hit': { send: { x: number; y: number } & Picked; reply: { hit: HitInfo | null } }
  'tondo:placement-origin': { send: NoFields; reply: { origin: PlacementOrigin } }
  'tondo:layer-placement': { send: { selector: string; target: DropTarget }; reply: { styles: FlowPlacement | null } }
  /** where a drop at (x, y) puts the layer; `at` is where a drag draws its copy */
  'tondo:move-target': {
    send: { selector: string; x: number; y: number; at?: Rect }
    reply: { result: { free: boolean; drop: LayoutDrop | null } }
  }
  /** the editable path at a selector, or under a point */
  'tondo:path': { send: PathQuery; reply: { hit: PathInfo | null } }
  /** the path editor draws its own copy: the original stays laid out, unpainted (null: painted again) */
  'tondo:path-editing': { send: { selector: string | null }; reply: NoFields }
  /** the image crop target at a selector or under a double-click point */
  'tondo:image-crop-target': { send: ImageCropQuery; reply: { hit: ImageCropTarget | null } }
  /** the crop editor draws its own copy: hide the underlying image/background while cropping */
  'tondo:crop-editing': { send: { selector: string | null; kind?: 'img' | 'background' }; reply: NoFields }
  'tondo:drawing-moving': { send: { selector: string | null }; reply: NoFields }
  /** `text`: the Text tool's hover, text layers only */
  'tondo:hover': {
    send: { x: number; y: number; text?: boolean; handoff?: boolean } & Picked
    reply: { hit: HoverHit | null }
  }
  'tondo:measure': {
    send: { selector: string; x: number; y: number; selected: string[]; handoff?: boolean }
    reply: { measure: ElementMeasure | null }
  }
  /** the element behind a selector, as a click on it would pick it */
  'tondo:select': { send: { selector: string }; reply: { hit: HitInfo | null } }
  /** where a selector's element is now: comment pins, outlines of a pick */
  'tondo:locate': {
    send: { selector: string }
    reply: { selector: string; rect: Rect | null; sizable: boolean; rotation: number; box: Size | null }
  }
  /** the live document with what an image export needs captured in; null when it could not be read */
  'tondo:snapshot': { send: NoFields; reply: { html: string | null } }
  /** initial live paint behind a mobile stage preview */
  'tondo:preview-ready': {
    send: { documentId: ReqId; checkMotion?: boolean }
    reply: {
      documentId: ReqId
      status: PreviewStatus
      motion?: boolean
      viewport?: { width: number; height: number; density: number }
    }
  }
  /** two current animation frames after the editor stopped moving the camera */
  'tondo:zoom-ready': { send: { since: number; timeout: number }; reply: NoFields }
  /** the prototype player's switch; answered once it has taken */
  'tondo:proto': { send: { on: boolean; hints?: boolean }; reply: { on: boolean } }
  /** a key offered to the screen's own key interactions */
  'tondo:proto-key': { send: { key: string }; reply: { handled: boolean } }
  'tondo:proto-scan': { send: NoFields; reply: { items: ScannedHotspot[] } }
}

interface FrameCommands {
  /** carries the private port (channel.ts) in its transfer list */
  'tondo:runtime-port': NoFields
  /** ⌘Y: draw the document as outlines */
  'tondo:outlines': { on: boolean }
  /** the canvas zooms: hold the design's animations still (hold.ts) */
  'tondo:hold': { on: boolean }
  /** the margin the iframe grew by, which the body is inset by */
  'tondo:bleed': { px: number }
  /** the canvas tool's cursor, worn over the document */
  'tondo:cursor': { cursor: string }
  /** text editing on or off; on at a point starts there with its text selected */
  /** `caret`: put the caret at the point rather than select the whole text */
  'tondo:edit': { on: boolean; x?: number; y?: number; caret?: boolean; protectInstances?: boolean }
  /** a ⌘-clicked #link: scroll to the element it names */
  'tondo:anchor': { id: string }
  'tondo:storage-init': { entries: [string, string][] }
  'tondo:storage-sync': { change: StorageChange }
  /** the player's missed click: flash where the hotspots are */
  'tondo:proto-hotspots': NoFields
  'tondo:proto-track-anchor': { anchorId: number; overlayKey: number } | { anchorId: null }
  /** session replay inside the frame (replay.ts) */
  'tondo:replay': { generation: number; options: Record<string, unknown> | null; url: string; snapshot: boolean }
}

interface FrameEvents {
  /** the runtime runs; the editor answers with the private port */
  'tondo:frame-ready': NoFields
  /** the document's look changed outside a render: what was measured is stale */
  'tondo:frame-updated': NoFields
  /** the document animates: a zoom holds it still (hold.ts) */
  'tondo:animates': NoFields
  /** the selected run inside an edited element changed */
  'tondo:text-selection': NoFields
  /** which formats the edited text's selection wears */
  'tondo:text-state': { state: TextFormatState }
  /** the element being edited, or null */
  'tondo:active': { hit: HitInfo | null }
  /** Escape while editing text */
  'tondo:edit-esc': NoFields
  /** Escape the document did not take */
  'tondo:esc': NoFields
  /** a right-click in the document, in design px */
  'tondo:context-menu': { x: number; y: number }
  /** the margin the document wants drawn outside its box */
  'tondo:bleed-want': { px: number }
  /** a prototype trigger fired; `press` reverts on release */
  'tondo:proto-action': { interaction: Interaction; press: boolean; rect: Rect; anchorId?: number }
  'tondo:proto-anchor': { overlayKey: number; rect: Rect }
  'tondo:storage-change': { change: StorageChange }
  'tondo:proto-release': NoFields
  /** a wheel no box of a playing screen could take, in px: the player's to scroll */
  'tondo:proto-wheel': { deltaX: number; deltaY: number }
}

/** Messages of a map, each `{ type, ...fields }`, with whatever else every one carries. */
type MessagesOf<Map, Fields, Extra = NoFields> = {
  [K in keyof Map]: { type: K } & Extra & Fields[K & keyof Fields]
}[keyof Map]

type Sends = { [K in keyof FrameRequests]: FrameRequests[K]['send'] }
type Replies = { [K in keyof FrameRequests as `${K}-result`]: FrameRequests[K]['reply'] }

export type FrameRequestType = keyof FrameRequests

/** what the editor posts to a frame's window */
export type EditorMessage =
  | MessagesOf<FrameRequests, Sends, { reqId?: ReqId }>
  | MessagesOf<FrameCommands, FrameCommands>

/** what a frame's runtime posts to the editor's window */
export type FrameMessage = MessagesOf<Replies, Replies, { reqId?: ReqId }> | MessagesOf<FrameEvents, FrameEvents>

export type EditorMessageOf<T extends EditorMessage['type']> = Extract<EditorMessage, { type: T }>
type FrameMessageOf<T extends FrameMessage['type']> = Extract<FrameMessage, { type: T }>

/** a request's reply, as the editor receives it */
export type FrameReply<K extends FrameRequestType> = FrameMessageOf<`${K}-result`>

/** a key the runtime relays from its own document */
interface KeyRelay {
  event: 'keydown' | 'keyup'
  key: string
  code: string
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  altKey: boolean
  repeat: boolean
}

/** a wheel the runtime relays while its text is edited, in design px */
interface WheelRelay {
  event: 'wheel'
  x: number
  y: number
  deltaX: number
  deltaY: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}

/** what travels over the private port */
export type RuntimePortMessage =
  | KeyRelay
  | WheelRelay
  | { event: 'edit-click' }
  /** the edited document; `edit` counts the runtime's edits, `discrete` keeps it out of a typing run */
  | { event: 'edited'; html: string; discrete?: boolean; edit?: number }
  | { event: 'prototype-fullscreen' }
  | { event: 'prototype-step'; key: 'ArrowLeft' | 'ArrowRight' }
  /** a mouse's Back or Forward button let go over a playing screen: the player's step, not the browser's */
  | { event: 'side-button'; direction: SideButtonStep }
  /** `tondo:settle` answered, after the saves it waited for */
  | { event: 'settled'; reqId: ReqId | undefined }
