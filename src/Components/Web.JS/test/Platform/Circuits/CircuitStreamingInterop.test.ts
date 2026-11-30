// Licensed to the .NET Foundation under one or more agreements.
// The .NET Foundation licenses this file to you under the MIT license.

import { afterEach, beforeEach, expect, jest, test } from '@jest/globals';
import { HubConnectionBuilder, HubConnectionState } from '@microsoft/signalr';
import { rejectPendingJSDataStreamAcks, sendJSDataStream } from '../../../src/Platform/Circuits/CircuitStreamingInterop';

beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

function setup() {
  const connection = new HubConnectionBuilder().withUrl('http://localhost/_blazor').build();
  jest.spyOn(connection, 'state', 'get').mockReturnValue(HubConnectionState.Connected);
  const send = jest.spyOn(connection, 'send').mockResolvedValue();
  const invoke = jest.spyOn(connection, 'invoke').mockResolvedValue(undefined);
  const completed = Promise.withResolvers<void>();
  sendJSDataStream(connection, new Uint8Array(5), 1, 1, completed.resolve);
  return { connection, send, invoke, completed };
}

test('checkpoint invocation rejection reports failure without waiting for the pipe acknowledgement', async () => {
  const { connection, send, invoke, completed } = setup();
  const error = new Error('Checkpoint not accepted.');
  invoke.mockRejectedValue(error);
  await jest.runAllTimersAsync();
  await completed.promise;
  expect(invoke).toHaveBeenCalledWith('ReceiveJSDataChunk', 1, 3, new Uint8Array([0]), null, true);
  expect(send).toHaveBeenLastCalledWith('ReceiveJSDataChunk', 1, -1, null, error.toString(), false);
  // No rejected acknowledgement may be left behind after failed acceptance.
  rejectPendingJSDataStreamAcks(connection, new Error('Connection closed.'));
  await Promise.resolve();
});

test('pipe acknowledgement rejection is observed while checkpoint acceptance is pending', async () => {
  const { connection, send, invoke, completed } = setup();
  const acceptance = Promise.withResolvers<void>();
  invoke.mockReturnValue(acceptance.promise);
  await jest.advanceTimersByTimeAsync(0);
  const error = new Error('Connection closed while accepting checkpoint.');
  rejectPendingJSDataStreamAcks(connection, error);
  await jest.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenLastCalledWith('ReceiveJSDataChunk', 1, -1, null, error.toString(), false);
  await completed.promise;
  acceptance.reject(new Error('Late acceptance failure.'));
  await Promise.resolve();
});

test('checkpoint acceptance does not replace pipe-write backpressure', async () => {
  const { connection, send, invoke, completed } = setup();
  await jest.advanceTimersByTimeAsync(0);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(3);
  // Deliver the real registered hub callback through SignalR dispatch.
  (connection as unknown as { _invokeClientMethod: (message: unknown) => void })._invokeClientMethod({
    target: 'JS.EndReceiveJSDataChunk', arguments: [1, 3, false],
  });
  await completed.promise;
  expect(send).toHaveBeenCalledTimes(3);
});
