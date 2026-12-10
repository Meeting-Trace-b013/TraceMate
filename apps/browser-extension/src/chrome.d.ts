/**
 * The few extension APIs this extension uses, declared by hand so the list
 * stays visible and matches the manifest's permissions: `runtime`,
 * `storage.local` (permission `storage`), `alarms` (permission `alarms`) and
 * the `tabs.onRemoved` event, which needs no permission and exposes only a
 * tab ID. Chrome and Edge implement the same promise-based API.
 */
declare namespace chrome {
  namespace runtime {
    interface MessageSender {
      id?: string;
      url?: string;
      origin?: string;
      frameId?: number;
      tab?: { id?: number };
    }
    interface Manifest {
      version: string;
    }
    interface Event<Listener> {
      addListener(listener: Listener): void;
    }
    const id: string | undefined;
    function getManifest(): Manifest;
    function sendMessage(message: unknown): Promise<unknown>;
    const onMessage: Event<
      (
        message: unknown,
        sender: MessageSender,
        sendResponse: (response: unknown) => void,
      ) => boolean | undefined
    >;
    const onInstalled: Event<() => void>;
    const onStartup: Event<() => void>;
  }

  namespace storage {
    const local: {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
  }

  namespace tabs {
    const onRemoved: runtime.Event<(tabId: number) => void>;
  }

  namespace alarms {
    interface Alarm {
      name: string;
    }
    function create(name: string, info: { periodInMinutes: number }): void;
    function get(name: string): Promise<Alarm | undefined>;
    const onAlarm: runtime.Event<(alarm: Alarm) => void>;
  }
}
