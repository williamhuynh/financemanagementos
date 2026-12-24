/** Something the user can put right. Its message is safe to show, and `status` is for API replies. */
export class Problem extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
