/** Calendar invite attendee payload + ACL role. Used by ingest and backfill. */

export type CalendarAttendeeIn = {
  email?: string;
  displayName?: string;
  responseStatus?: string;
  organizer?: boolean;
  self?: boolean;
};

export type CalendarAttendeePayload = {
  email: string | null;
  displayName: string | null;
  responseStatus: string | null;
  organizer: boolean;
  self: boolean;
};

export function calendarAttendeesPayload(
  attendees: CalendarAttendeeIn[] | undefined,
): CalendarAttendeePayload[] {
  return (attendees ?? []).map((a) => ({
    email: a.email ?? null,
    displayName: a.displayName ?? null,
    responseStatus: a.responseStatus ?? null,
    organizer: Boolean(a.organizer),
    self: Boolean(a.self),
  }));
}

export function calendarAttendeeRole(
  email: string,
  isOrganizerFlag: boolean | undefined,
  organizerEmail: string,
): "organizer" | "attendee" {
  const e = email.toLowerCase().trim();
  const org = organizerEmail.toLowerCase().trim();
  if (isOrganizerFlag) return "organizer";
  if (e && org && e === org) return "organizer";
  return "attendee";
}
