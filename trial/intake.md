# The trial's intake

Paste everything below the line into the coordinator's session as your first message (runbook step 4). It is the toy project, in your own words. Answer the coordinator's questions as you would for a real project: the words below settle the main points, and the rest is yours to decide on the spot.

---

I'd like a small command-line weather tool for my family. We check the weather every morning before school and work, and opening a website for it is slow. I want to type one short command in the terminal and see what matters.

What it should do:

- Keep a short list of our places, each with a name we choose and its latitude and longitude: home, school, and the town where the grandparents live. I can add a place, list them, remove one, and pick which one is the default.
- Show the weather now for a place, or for the default place when I don't name one: the temperature, what it feels like, what the sky is doing, and the wind.
- Show today for a place: the high and the low, and the chance of rain for each of the next few hours.
- Temperatures are always shown in whole degrees, rounded to the nearest degree: 12.6 shows as 13, and 12.4 as 12. Celsius by default, with an option for Fahrenheit.
- When the weather service can't be reached, or I give a place it doesn't know, it says so in one plain line and exits with a non-zero code. No stack traces.

How it should be built:

- TypeScript on Node, with no runtime dependencies if that's reasonable.
- It uses one public weather API, Open-Meteo, which needs no key or account. It sends the service the coordinates and nothing else.
- The tests never call the real service: they use a stand-in that behaves like it. A check against the real service is fine, but only when I ask for it, with a separate command.
- Our places are kept in a file in the user's own folder, never in the repo. An environment variable can point it at another folder instead, so it can be tried out, or tested, without touching our real list.
- It logs ids, codes and timings, never a place's name or its coordinates.

Not now: alerts or notifications, a graphical app, accounts, maps, history, or anything that runs in the background.

It's for my family to rely on, so I want it built the careful way, with every check the factory has. Run it at `autonomous`: decide what you can, and bring me only what you must. I'd rather it stays small: two or three milestones at most.
