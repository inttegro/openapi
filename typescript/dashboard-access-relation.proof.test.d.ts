import type { ResponseRelation } from "./contract-ir";
import type {
  Assert,
  RelationHolds,
  RelationRequestValues,
  SetPath,
} from "./proof-kernel";

type CreateDashboardSessionRelation = ResponseRelation<
  "createDashboardSession",
  "200",
  "application/json"
>;

type CreateRequest = {
  readonly principal: {
    readonly external_id: "external_actor_17";
    readonly display_name: "Current presentation name";
  };
  readonly access: { readonly profile: "finance_viewer" };
  readonly experience: {
    readonly surfaces: { readonly overview: true };
    readonly entry_point: "overview";
  };
  readonly lifetime: { readonly inactivity_timeout: 900 };
};

type CreateParameters = {
  readonly path: Record<string, never>;
  readonly query: Record<string, never>;
  readonly header: {
    readonly "Inttegro-App-ID": "app_child17";
    readonly "Idempotency-Key": "dashboard-create-17";
  };
  readonly cookie: Record<string, never>;
};

type CreateResponse = {
  readonly dashboard_session: {
    readonly principal: {
      readonly external_id: "external_actor_17";
      // Why: presentation data belongs to the durable principal and can retain
      // an earlier value when the same external identity is reused.
      readonly display_name: "Earlier presentation name";
    };
    readonly subject_app_id: "app_child17";
    readonly resolved_experience: {
      readonly surfaces: { readonly overview: true };
      readonly entry_point: "overview";
    };
    readonly access: { readonly profile: "finance_viewer" };
    readonly inactivity_timeout: 900;
  };
};

type CreateValues = RelationRequestValues<CreateRequest, CreateParameters>;

type _ApplicationContextAndStablePrincipalAreSound = Assert<
  RelationHolds<CreateValues, CreateResponse, CreateDashboardSessionRelation>
>;

type WrongSubject = SetPath<
  CreateResponse,
  "/dashboard_session/subject_app_id",
  "app_unrelated"
>;

type _RejectCrossApplicationResponse = Assert<
  // @ts-expect-error the selected Inttegro-App-ID fixes the response subject
  RelationHolds<CreateValues, WrongSubject, CreateDashboardSessionRelation>
>;
