# Why flow-wing

Most applications run flows to do their work: load this, check that, save it, tell someone. We mostly think about the happy path. But
the services behind it fail, so sooner rather than later the code also has to be robust, safe and resilient.

That often comes as an afterthought and in fragments: a retry here, a time limit there, a cleanup in a `catch`. The code becomes
convoluted. AI has made software cheaper to write, and it can write all of this too, but not necessarily with the right abstractions.
So robustness has to be a goal from the start.

JavaScript's native features, such as `async`/`await` and `AbortSignal`, are the building blocks. flow-wing puts them together, so you
can focus on the happy path and have no helpers of your own to build and maintain.

The right abstractions:

- **Don't interfere with your code.** Time limits, retries and undo are built in, and stand beside a step, not inside it.
- **Are open for extension, closed for modification.** Hooks, plugins and a journal add more, and the step stays as it is.
- **Compose.** A step is a plain function that also works without flow-wing, and a flow can be a step of another flow.

The decisions stay yours: how long is too long, what is safe to repeat, and how to undo it. And flow-wing works inside one service. It
doesn't replace an architecture where systems talk through events, when that fits the case.
