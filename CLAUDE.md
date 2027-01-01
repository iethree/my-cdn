# my.cdn

## UI rules

- Never put a one-sided border (`border-left`, `border-inline-start`, etc.) on an element that has `border-radius`. The thick side bends around the rounded corners and looks wrong. For an accent, use a full border, a tinted background, or a separate bar element with its own radius; or drop the radius.
