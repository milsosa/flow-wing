## See it happen

An order reserves the stock, charges the card and ships the parcel. Here the server is killed while it talks to the courier. Then it
starts again:

[[demo crash]]

The stock and the card are left alone, because what they did was saved. The call to the courier was cut off, so it is made again. That
is safe because it carries the order number, and the courier sends one parcel for each.

In the second case the courier refuses the parcel after the restart, and the steps from before the crash are undone.

These are recordings. We killed a real process, with stand-ins for the stock, the payment service and the courier. The
journal is `saveIn`, in the file `save.ts`: about 30 lines of the shop's own code, not a part of flow-wing. It is
[explained below](#a-store-of-your-own).
