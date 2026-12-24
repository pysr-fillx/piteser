// TanStack's OpenAI declarations use this DOM alias. Node exposes the
// equivalent fetch header type through RequestInit without loading DOM APIs.
type HeadersInit = NonNullable<RequestInit['headers']>
