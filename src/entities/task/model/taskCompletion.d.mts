export interface TaskCompletion {
  taskId: string;
  done: boolean;
  doneAt: number | null;
  updatedAt: number;
}
export function createTaskCompletion(taskId: string, done: boolean, now?: number): TaskCompletion;
