package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.data.model.FamilyGoals
import com.vow.app.data.model.WantChildren
import com.vow.app.data.model.RelationshipType
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes

@Composable
fun OnboardingFamilyGoalsScreen(
    onComplete: () -> Unit
) {
    var selectedFamilyGoals by remember { mutableStateOf<FamilyGoals?>(null) }
    var selectedWantChildren by remember { mutableStateOf<WantChildren?>(null) }
    var selectedRelationshipType by remember { mutableStateOf<RelationshipType?>(null) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Top,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Step 8 of 8",
            fontSize = 14.sp,
            color = VowColors.OnSurfaceVariant
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Family & Relationship Goals",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Help us find people with similar goals",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(32.dp))

        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(16.dp)
        ) {
            // Family Goals
            VStack(spacing = 8.dp) {
                Text("What are your family goals?", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    FamilyGoals.values().forEach { goal ->
                        val isSelected = selectedFamilyGoals == goal
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = androidx.compose.material3.CardDefaults.cardColors(
                                containerColor = if (isSelected) VowColors.Primary else VowColors.Surface,
                                contentColor = if (isSelected) VowColors.OnPrimary else VowColors.OnSurface
                            ),
                            shape = VowShapes.medium,
                            onClick = { selectedFamilyGoals = goal }
                        ) {
                            Row(modifier = Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(goal.value.capitalize(), fontSize = 16.sp)
                                if (isSelected) Icon(androidx.compose.material.icons.Icons.Default.CheckCircle, "", tint = VowColors.OnPrimary)
                            }
                        }
                    }
                }
            }

            // Want Children
            VStack(spacing = 8.dp) {
                Text("Do you want children?", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    WantChildren.values().forEach { want ->
                        val isSelected = selectedWantChildren == want
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = androidx.compose.material3.CardDefaults.cardColors(
                                containerColor = if (isSelected) VowColors.Primary else VowColors.Surface,
                                contentColor = if (isSelected) VowColors.OnPrimary else VowColors.OnSurface
                            ),
                            shape = VowShapes.medium,
                            onClick = { selectedWantChildren = want }
                        ) {
                            Row(modifier = Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(when (want) {
                                    WantChildren.YES -> "Yes, definitely"
                                    WantChildren.MAYBE -> "Maybe someday"
                                    WantChildren.NOT_SURE -> "Not sure"
                                    WantChildren.NO -> "No, don't want"
                                }, fontSize = 16.sp)
                                if (isSelected) Icon(androidx.compose.material.icons.Icons.Default.CheckCircle, "", tint = VowColors.OnPrimary)
                            }
                        }
                    }
                }
            }

            // Relationship Type
            VStack(spacing = 8.dp) {
                Text("What type of relationship?", fontSize = 16.sp, fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnBackground)
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    RelationshipType.values().forEach { type ->
                        val isSelected = selectedRelationshipType == type
                        Card(
                            modifier = Modifier.fillMaxWidth(),
                            colors = androidx.compose.material3.CardDefaults.cardColors(
                                containerColor = if (isSelected) VowColors.Primary else VowColors.Surface,
                                contentColor = if (isSelected) VowColors.OnPrimary else VowColors.OnSurface
                            ),
                            shape = VowShapes.medium,
                            onClick = { selectedRelationshipType = type }
                        ) {
                            Row(modifier = Modifier.padding(16.dp), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(when (type) {
                                    RelationshipType.SERIOUS -> "Serious, long-term"
                                    RelationshipType.MARRIAGE -> "Marriage-minded"
                                    RelationshipType.OPEN -> "Open to possibilities"
                                }, fontSize = 16.sp)
                                if (isSelected) Icon(androidx.compose.material.icons.Icons.Default.CheckCircle, "", tint = VowColors.OnPrimary)
                            }
                        }
                    }
                }
            }
        }

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.weight(1f))

        Button(
            onClick = {
                if (selectedFamilyGoals != null && selectedWantChildren != null && selectedRelationshipType != null) {
                    onComplete()
                }
            },
            modifier = Modifier.fillMaxWidth(),
            enabled = selectedFamilyGoals != null && selectedWantChildren != null && selectedRelationshipType != null,
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary,
                disabledContainerColor = VowColors.OnSurfaceMuted.copy(alpha = 0.3f)
            )
        ) {
            Text("Complete Profile", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}

@Composable
fun VStack(
    modifier: Modifier = Modifier,
    spacing: androidx.compose.ui.unit.Dp = 0.dp,
    content: @Composable () -> Unit
) {
    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(spacing), content = content)
}