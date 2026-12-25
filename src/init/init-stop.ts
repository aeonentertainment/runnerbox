// A reason to stop that isn't a fault, such as the person saying no or the machine needing them
// first. Init prints its message alone, without "failed".
export class InitStop extends Error {}
