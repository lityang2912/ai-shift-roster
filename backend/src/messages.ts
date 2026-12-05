/** Staff-facing text for a (re)published roster week. */
export function publishedMessage(weekStart: string, republished: boolean): string {
  return republished
    ? `The roster for week ${weekStart} was updated and republished — check your shifts.`
    : `New roster published for week ${weekStart}.`;
}
