export function isCrtEligible({ reply_count, is_following, explicit_follow, explicit_unfollow }) {
  return Number(reply_count) >= 1
    && (is_following === 1 || explicit_follow === 1 || explicit_follow === true)
    && !explicit_unfollow;
}

export function computeActivityAt({ last_reply_at, create_at }) {
  return Number(last_reply_at) > 0 ? Number(last_reply_at) : Number(create_at || 0);
}
