export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => part[0]!.toUpperCase())
    .join("");
}

export function resolvePhoto(photo: string): string {
  if (/^https?:\/\//.test(photo)) return photo;
  return `${import.meta.env.BASE_URL}photos/${photo}`;
}
