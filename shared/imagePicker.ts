export type ImageScope = 'canvas' | 'account' | 'workspace'

export interface PickerImage {
  handle: string
  mime: string
  size: number
  description?: string
  source_canvas_id: string | null
  source_canvas_name?: string
  uploaded_at: string
  /** Only images already on the destination canvas have a usable URL. */
  url?: string
}

export interface ImagePage {
  files: PickerImage[]
  next_offset: number | null
}
