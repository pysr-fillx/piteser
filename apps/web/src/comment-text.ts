import { boardTakeaway, type BoardComment } from '@piteser/core'

export function commentText(comment: BoardComment) {
  return comment.author ? (comment.takeaway ?? boardTakeaway(comment.body)) : comment.body
}
