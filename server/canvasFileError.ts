/** Only these refusals are safe to show in the picker. */
export class CanvasFileError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
