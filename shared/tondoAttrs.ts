/**
 * Every `data-tondo-*` attribute Tondo writes or reads, in one place. Most of them sit in a frame's
 * stored HTML: a persisted contract that comments, element links, components, prototypes, locks and
 * drawings hang on, and that agents are told to keep when they rewrite markup. A misspelt copy
 * matches nothing and fails silently, so code names an attribute through `TONDO_ATTR`, never as a
 * string. Each key is the attribute's name after `data-tondo-`, in camelCase.
 *
 * Spelled out on purpose elsewhere: tests (they check the stored format on their own), prose for
 * agents and people (tool descriptions, guides, error messages), `public/tondo-sync.js` (shipped
 * unbundled) and functions serialized into a browser page (`page.evaluate`), which cannot import.
 */
export const TONDO_ATTR = {
  /* --- elements and layers --- */
  /** an element's stable id (6 lowercase letters or digits): what comments and element links point at */
  id: 'data-tondo-id',
  /** a layer's name as the Layers panel shows it */
  name: 'data-tondo-name',
  /** a locked layer: the stage will not hover, pick or edit it or anything inside it */
  locked: 'data-tondo-locked',
  /** a layer hidden with the Layers panel's eye, switched off with an inline display */
  hidden: 'data-tondo-hidden',
  /** the inline display a hidden layer had (with ` !important` when it had it), put back on show */
  display: 'data-tondo-display',

  /* --- drawing and text --- */
  /** a drawn layer and its kind: `group`, `path`, `text`, `image`, `svg` or a shape tool's name */
  drawing: 'data-tondo-drawing',
  /** on `<body>`: a standalone element, a drawing on the canvas with no frame around it */
  canvasElement: 'data-tondo-canvas-element',
  /** a paragraph edited as one text layer */
  text: 'data-tondo-text',
  /** a styled run being inserted while a text edit restyles a selection; never saved */
  run: 'data-tondo-run',
  /** the hidden `<svg>` that holds an imported file's gradients, clips and masks: no layer of its own */
  defs: 'data-tondo-defs',

  /* --- components (.context/specs/components.md) --- */
  /** a component's main */
  component: 'data-tondo-component',
  /** an instance's root, naming its component */
  instance: 'data-tondo-instance',
  /** on an instance: the component revision its markup was last rendered from */
  rev: 'data-tondo-rev',
  /** on an instance: its prop values, as JSON */
  props: 'data-tondo-props',
  /** On a nested override, the names in props that still follow the parent. */
  inherited: 'data-tondo-inherited',
  /** on an instance: its per-part overrides, as JSON */
  overrides: 'data-tondo-overrides',
  /** a template element's stable key: what an override is pinned to */
  part: 'data-tondo-part',
  /** a template element whose children each instance supplies */
  slot: 'data-tondo-slot',
  /** on a `<template slot>` of a stored reference: the part key of the slot it fills, which stays
   *  the slot's when it is renamed */
  slotKey: 'data-tondo-slot-key',
  /** on a slot: the components suggested for it, comma-separated */
  slotSuggest: 'data-tondo-slot-suggest',
  /** `label` binds the text; `href:link,--accent:accent,style.color:ink` bind attributes and styles */
  prop: 'data-tondo-prop',
  /** `showIcon`, `!showIcon`, `tone=ghost` or `tone!=ghost`: the element exists only when this holds */
  if: 'data-tondo-if',
  /** a `<tondo-use>` that could not be rendered when its frame was read, kept whole (base64url source) */
  lostUse: 'data-tondo-lost-use',
  /** a component's scoped CSS in the head of a frame that uses it */
  componentCss: 'data-tondo-component-css',
  /** a stylesheet link or framework script a component brought into a frame's head */
  componentHead: 'data-tondo-component-head',
  /** the stylesheet update_component writes in the frame holding the main */
  componentSource: 'data-tondo-component-source',
  /** a detached instance's root: `<component id>.<rev>`, what its frozen stylesheet is scoped to */
  detachedFrom: 'data-tondo-detached-from',
  /** that frozen stylesheet, in the head of the frame holding the detached element */
  detachedCss: 'data-tondo-detached-css',

  /* --- tokens, themes and fonts --- */
  /** the `<style>` block of the canvas's design tokens, composed in when a frame is read */
  tokens: 'data-tondo-tokens',
  /** switches a frame or a subtree to a token theme: `<html data-tondo-theme="dark">` */
  theme: 'data-tondo-theme',
  /** the `<style>` block of `@font-face` rules for the custom fonts a frame uses */
  fonts: 'data-tondo-fonts',
  /** the `<link>` to the hosted web fonts a frame uses */
  webfonts: 'data-tondo-webfonts',
  /** the `<style>` block of fonts a PDF import embedded */
  pdfFonts: 'data-tondo-pdf-fonts',

  /* --- prototypes (shared/prototype.ts) --- */
  /** an interaction's trigger: `click`, `hover`, `press`, `key:Escape` … */
  on: 'data-tondo-on',
  /** an interaction's action: `navigate:<frameId>`, `back`, `overlay:<frameId>` … */
  action: 'data-tondo-action',
  /** how a navigation animates: `dissolve`, `slide-left` … */
  transition: 'data-tondo-transition',
  /** a transition's length in milliseconds */
  duration: 'data-tondo-duration',
  /** where an overlay opens: `center`, `anchor` … */
  overlayPosition: 'data-tondo-overlay-position',
  /** an anchored overlay's offset from its anchor, `x,y` */
  overlayOffset: 'data-tondo-overlay-offset',
  /** whether a click outside an overlay closes it */
  overlayCloseOutside: 'data-tondo-overlay-close-outside',
  /** whether an overlay dims what is behind it */
  overlayBackdrop: 'data-tondo-overlay-backdrop',
  /** several interactions on one element, as a JSON array of `{ on, action, … }` */
  interactions: 'data-tondo-interactions',

  /* --- the editor's own markup, outside stored frame HTML --- */
  /** the `<iframe>` a canvas frame renders in */
  frame: 'data-tondo-frame',
  /** the `<iframe>` a prototype player screen renders in */
  protoFrame: 'data-tondo-proto-frame',
  /** the session replay recorder's `<script>` inside a frame */
  replay: 'data-tondo-replay',
  /** the park, where far frames' iframes wait out of sight (`useParkedFrames`); session replay records nothing in it */
  park: 'data-tondo-park',
  /** the `<style>` of rules a layer pasted into another frame carried with it */
  carried: 'data-tondo-carried',
  /** the scope a carried layer's rules are cut to */
  carriedScope: 'data-tondo-carried-scope',
  /** the height release a render installs to measure a frame's content (`server/screenshot.ts`) */
  fit: 'data-tondo-fit',
  /** the `<style>` a website import's collected CSS rides in */
  import: 'data-tondo-import',

  /* --- the embeddable sync snippet (public/tondo-sync.js) --- */
  /** a subtree the snippet redacts before it uploads */
  mask: 'data-tondo-mask',
  /** an element the snippet never uploads */
  syncIgnore: 'data-tondo-sync-ignore',
  /** the `<style>` the snippet's collected CSS rides in */
  sync: 'data-tondo-sync',
} as const

/** What every Tondo attribute starts with: a prop may not take a name that would read as one. */
export const TONDO_ATTR_PREFIX = 'data-tondo-'

/** Persisted import identity. Community copies strip it even without the original importer. */
export const FIGMA_COMPONENT_ATTR = 'data-figma-component'
