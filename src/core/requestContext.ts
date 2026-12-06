import { AsyncLocalStorage } from "async_hooks";

type Store = {
    requestId: string;
};

export const requestContext = new AsyncLocalStorage<Store>();

export const getRequestId = () => {
    return requestContext.getStore()?.requestId;
};
