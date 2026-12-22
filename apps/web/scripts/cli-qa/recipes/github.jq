map(select(.author != null and .author.is_bot == false and .state == "OPEN")
    | {id, title, body, createdAt, state, authorName: .author.login})
