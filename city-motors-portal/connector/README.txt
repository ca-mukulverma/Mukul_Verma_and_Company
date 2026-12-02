City Motors Tally connector
===========================

This sends the salesmen's figures from TallyPrime on this PC to the portal.
It only reads from Tally; it never changes anything in Tally.

1. TallyPrime: F1 (Help) > Settings > Connectivity > "TallyPrime acts as" = Both
   (or Server), port 9000. Keep both City Motors companies open.
2. Install Node.js (LTS) from https://nodejs.org (once).
3. Double-click start-connector.bat. Keep the window open (you can minimise it).

It sends an update when it starts, then at 11:30, 13:00, 16:00 and 19:00
(changeable on the portal: Settings), and when "Refresh now" is pressed on
the portal (in office hours). If the PC was off at an update time, it sends
the update as soon as it is started.
Press Enter in the window to send an update at once.

To start it with Windows: press Win+R, type  shell:startup  and press Enter,
then put a shortcut to start-connector.bat in the folder that opens.
