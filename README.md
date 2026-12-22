# Dimod Unpackanger

A small web app that downloads a public Dimod Warp project as an `.sb3` file.
For HTML games, it looks for an embedded `.sb3` archive and extracts it.

An ordinary standalone HTML game does not contain its original Scratch blocks,
so it cannot be converted losslessly to `.sb3`. The app reports that case rather
than producing a broken project.

## Run locally

Requires Node.js 18 or newer.

```sh
npm start
```

Open [http://localhost:3000](http://localhost:3000).

Run the focused tests with:

```sh
npm test
```

Only public `dimod.org` project links and Dimod's public project asset hosts are
accepted. The converter does not ask for or store a Dimod login.
