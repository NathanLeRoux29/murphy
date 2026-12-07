/** The camera is refused to the app: said under the field, and read aloud. */
export const CAMERA_DENIED = 'Murphy n’a pas accès à l’appareil photo.';

/** A photo picked could not be prepared. */
export const PHOTO_UNPREPARED = 'Cette photo n’a pas pu être préparée.';

/** Photos of an unsent message are gone from the phone: they left the message, which stays. */
export function photosGone(count: number): string {
  return count === 1
    ? 'Une photo n’est plus sur le téléphone : elle a été retirée du message.'
    : `${String(count)} photos ne sont plus sur le téléphone : elles ont été retirées du message.`;
}

/** Every photo of a message without text is gone from the phone: the message left the list. */
export const MESSAGE_PHOTOS_GONE =
  'Ce message n’a plus de photo sur le téléphone : il a été retiré.';
