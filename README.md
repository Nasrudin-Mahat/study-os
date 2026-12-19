# Study OS

Study OS is a desktop app I built to bring together study deadlines, course materials and active recall. It grew out of having to check Canvas and course websites separately to figure out what to work on.

- **Planning:** view tasks, deadlines and supported calendar feeds.
- **Study:** organise notes and course material by subject.
- **Practice:** use active recall, flashcards and an exam practice workflow.
- **Review:** get AI-assisted feedback on assignments when a provider is configured.

Built with Electron, React, TypeScript, Node.js and SQLite. This portfolio snapshot contains the application code, not my notes, calendar feeds, API keys or local database.

## Run locally

From a terminal with Node.js and npm installed:

```sh
npm ci
npm --prefix renderer ci
npm start
```

Run `npm run dev` for development. Configure optional feeds and AI providers with your own credentials. The included course catalogue uses example USN course labels; the repository does not ship user-generated study data.
