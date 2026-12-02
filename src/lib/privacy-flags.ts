/**
 * Temporary privacy switches.
 *
 * SHOW_USER_PHOTOS: when false, no profile photo (uploaded or generated) is
 * shown anywhere in the app; every avatar falls back to the person's initials,
 * and photo upload is hidden on the profile page.
 *
 * SHOW_USER_EMAILS: when false, user email addresses are hidden for everyone,
 * including the admin: in the user lists, on the user detail pages and in the
 * admin's Edit User form (the stored email is left unchanged on save).
 *
 * Set either back to true to restore the old behaviour.
 */
export const SHOW_USER_PHOTOS = false;
export const SHOW_USER_EMAILS = false;
