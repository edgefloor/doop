// C ABI of the tondoblitz Rust static library (ios/BlitzKit/rust).
// One TondoBlitzDoc per frame. Drive every call for a document from one serial
// queue. Coordinates are CSS pixels in the frame's own space.
#ifndef TONDOBLITZ_H
#define TONDOBLITZ_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct TondoBlitzDoc TondoBlitzDoc;
typedef void (*TondoBlitzWakeCallback)(size_t doc_id);

/// Called from a network thread when a pending font or image for `doc_id` arrives.
void tondoblitz_set_wake_callback(TondoBlitzWakeCallback callback);

TondoBlitzDoc *tondoblitz_doc_new(const char *html, const char *base_url, uint32_t width, uint32_t height, float scale);
void tondoblitz_doc_free(TondoBlitzDoc *doc);
size_t tondoblitz_doc_id(const TondoBlitzDoc *doc);
void tondoblitz_doc_set_html(TondoBlitzDoc *doc, const char *html);
void tondoblitz_doc_set_viewport(TondoBlitzDoc *doc, uint32_t width, uint32_t height, float scale);
bool tondoblitz_doc_loading(const TondoBlitzDoc *doc);

/// Let the canvas supply its own backdrop. Defaults to white and persists across HTML changes.
void tondoblitz_doc_set_transparent(TondoBlitzDoc *doc, bool transparent);

/// RGBA8, premultiplied alpha. Free with tondoblitz_buffer_free.
uint8_t *tondoblitz_doc_render(TondoBlitzDoc *doc, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// Same, with CSS animations advanced to `time` seconds.
uint8_t *tondoblitz_doc_render_at(TondoBlitzDoc *doc, double time, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// True when the document has running CSS animations or transitions.
bool tondoblitz_doc_is_animating(const TondoBlitzDoc *doc);
/// Paint only the frame region (x, y, width, height in CSS px) at `scale` bitmap px per CSS px.
uint8_t *tondoblitz_doc_render_region(TondoBlitzDoc *doc, float scale, float x, float y, float width, float height,
                                     uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// Same, with CSS animations advanced to `time` seconds.
uint8_t *tondoblitz_doc_render_region_at(TondoBlitzDoc *doc, double time, float scale, float x, float y, float width,
                                        float height, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
void tondoblitz_buffer_free(uint8_t *ptr, size_t len);

/// Node ids are opaque non-zero values; 0 means none.
uint64_t tondoblitz_doc_element_from_point(TondoBlitzDoc *doc, float x, float y);
/// The element a tap there selects: its drawing, else the nearest element with a box.
uint64_t tondoblitz_doc_pick_from_point(TondoBlitzDoc *doc, float x, float y);
uint64_t tondoblitz_doc_query_selector(const TondoBlitzDoc *doc, const char *selector);
uint64_t tondoblitz_node_parent(const TondoBlitzDoc *doc, uint64_t node);
/// out receives x, y, width, height in CSS pixels.
bool tondoblitz_node_rect(const TondoBlitzDoc *doc, uint64_t node, float *out);
/// JSON: {id, tag, idAttr, classes, selector, text, parent, rect}. Free with tondoblitz_string_free.
char *tondoblitz_node_info(const TondoBlitzDoc *doc, uint64_t node);
void tondoblitz_string_free(char *ptr);

#ifdef __cplusplus
}
#endif
#endif
