---
title: "An Administrator Must Approve"
category: howto
service: teams-mcp
tags: [entra, admin-consent, administrator, polish, english]
version: "1.0.0"
created: "2026-12-21"
last_updated: "2026-12-21"
description: "What to do when the organization lets only an administrator approve teams-mcp, with a short text to send in Polish and English."
---

# An administrator must approve

You need this when the sign-in page asks for an administrator's approval (for example **Approval
required**), or `teams-mcp doctor` says that an
administrator has to approve a permission.

## Your steps

1. If you may register applications, do steps 1 to 4 of [Register teams-mcp](register-in-entra.md).
   If not, the administrator does them; the text below has a sentence for that case.
2. Add the profile and print the address of the approval page:

   ```bash
   teams-mcp profile add contoso --tenant <Directory (tenant) ID> --client <Application (client) ID>
   teams-mcp consent-url --profile contoso
   ```

3. Send one of the texts below. Replace the parts in `<...>`, and delete the lines about features you do not use.
4. After the approval:

   ```bash
   teams-mcp login --profile contoso
   teams-mcp doctor
   ```

If the sign-in page offers a field to request approval, you can use it instead. The organization has then
switched on the *admin consent workflow*, and its reviewers get your request by e-mail.

## Text in English

> **Subject: Approval of an application for my Teams chats**
>
> Hello,
>
> I would like to use teams-mcp, an open-source program (Apache-2.0) that lets an AI assistant on my
> computer read and answer my own Microsoft Teams chats. Please approve its permissions.
>
> - It works only as the signed-in user (delegated permissions). It sees nothing that I cannot see in Teams.
> - It runs on my computer and connects only to Microsoft. Its makers have no access to it.
> - The AI assistant that I use with it, **\<name and provider\>**, receives the chats I let it read.
> - It is registered in our own organization, for our accounts only: \<Application (client) ID\>
>
> Permissions, all delegated:
>
> - `User.Read`, `Chat.Read`: who I am, reading my chats
> - `ChatMessage.Send`: sending messages in my name
> - `User.ReadBasic.All`: finding colleagues by name
> - `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`: reading the channels of my teams
> - `ChannelMessage.Send`: writing in channels in my name
>
> Approval page: \<output of consent-url\>
>
> The approval counts for the whole organization. If only some people should use the application, set
> "Assignment required?" to Yes in Enterprise apps and assign them.
>
> Program and security information: https://github.com/softspark/teams-mcp
>
> Thank you

If you cannot register applications yourself, replace the line about the registration with:

> - It is not registered yet. Please register it by this guide and send me both ids:
>   https://github.com/softspark/teams-mcp/blob/main/kb/howto/register-in-entra.md

## Text in Polish

> **Temat: Prośba o zatwierdzenie aplikacji do moich czatów w Teams**
>
> Dzień dobry,
>
> chcę korzystać z teams-mcp, programu open source (Apache-2.0), dzięki któremu asystent AI na moim
> komputerze może czytać moje własne czaty w Microsoft Teams i na nie odpowiadać. Proszę o zatwierdzenie
> jego uprawnień.
>
> - Działa wyłącznie jako zalogowany użytkownik (uprawnienia delegowane). Nie widzi niczego, czego sam(a) nie widzę w Teams.
> - Działa na moim komputerze i łączy się tylko z Microsoftem. Autorzy programu nie mają do niego dostępu.
> - Asystent AI, z którym go używam, **\<nazwa i dostawca\>**, otrzymuje te czaty, które pozwolę mu przeczytać.
> - Jest zarejestrowany w naszej organizacji i tylko dla naszych kont: \<identyfikator aplikacji (klienta)\>
>
> Uprawnienia, wszystkie delegowane:
>
> - `User.Read`, `Chat.Read`: kim jestem, odczyt moich czatów
> - `ChatMessage.Send`: wysyłanie wiadomości w moim imieniu
> - `User.ReadBasic.All`: wyszukiwanie osób z firmy po nazwisku
> - `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`: odczyt kanałów moich zespołów
> - `ChannelMessage.Send`: pisanie na kanałach w moim imieniu
>
> Strona zatwierdzenia: \<wynik polecenia consent-url\>
>
> Zgoda obejmuje całą organizację. Jeśli z aplikacji mają korzystać tylko wybrane osoby, proszę w ustawieniach
> aplikacji (Enterprise apps) włączyć wymóg przypisania („Assignment required?”) i przypisać te osoby.
>
> Program i informacje o bezpieczeństwie: https://github.com/softspark/teams-mcp
>
> Dziękuję

Jeśli nie możesz samodzielnie rejestrować aplikacji, zastąp punkt o rejestracji tym:

> - Nie jest jeszcze zarejestrowany. Proszę o rejestrację według tej instrukcji i przesłanie mi obu identyfikatorów:
>   https://github.com/softspark/teams-mcp/blob/main/kb/howto/register-in-entra.md

## For the administrator

- Opening the approval page needs the role Cloud Application Administrator, Application Administrator,
  AI Administrator or Privileged Role Administrator.
- The page shows the permissions of the registration. Compare them with the list in the message.
- After **Accept** the browser goes to an address that starts with `http://localhost` and can show an
  error, because nothing listens there. `admin_consent=True` in the address means that the approval is stored.
- The approval can be taken back under **Entra ID** > **Enterprise apps** > `teams-mcp` > **Permissions**.

## Sources

- [Grant tenant-wide admin consent](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent)
- [Admin consent on the Microsoft identity platform](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent)
- [Configure the admin consent workflow](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/configure-admin-consent-workflow)
- [Manage app consent policies](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-app-consent-policies)
