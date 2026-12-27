import { testRenderBudgets } from "./budget-tests";

// Its own suite, so CI can run the slow tasks board beside the shell scenarios.
testRenderBudgets("tasks.html");
