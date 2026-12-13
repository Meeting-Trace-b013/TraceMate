# API modules

Domain operations live here. `auth` holds accounts and sessions. `projects` holds projects, membership and the reusable project authorization check. `meetings` holds meetings, attendance, consent and the latest recorder presence report (`presence.ts`). `recordings` holds audio intake. `clock` serves the database clock for desktop clock alignment (ADR 010). HTTP routes call modules and handle transport concerns such as request validation and response codes.
