# Java modules

A Maven multi-module build with the wrapper. `just` recipes at the repository root run everything;
from this directory:

```sh
./mvnw verify        # compile, test, format check
./mvnw spotless:apply
```

Libraries compile for Java 17 (`--release 17`); the build runs on the JDK pinned in `.sdkmanrc`.
Nothing is published.

| Module | What it is |
| --- | --- |
| [`oae-model`](java/oae-model/README.md) | The domain layer of the model: the six calls as typed, fluent objects, identity, the value objects, the context and the traits. No delivery, no JSON library, no protobuf runtime |
| [`oae-proto`](java/oae-proto/README.md) | The model as generated Java (protoc), from `spec/proto`. Committed, never edited by hand; a dependency of `oae-model`'s tests only |
| `oae-client-core` | The delivery queue, retries and the public transport and codec contracts over the model's calls, without a JSON library |
| [`oae-client` | The default client: Jackson 3 JSON and `java.net.http` |
