export class BrandError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export class StaleBrandReview extends BrandError {
  constructor() {
    super(409, 'The canvas changed. Review again.')
  }
}
